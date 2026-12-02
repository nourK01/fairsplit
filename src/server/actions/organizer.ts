"use server";

import { z } from "zod";
import { ENGINE_VERSION } from "@/lib/engine/compute";
import { convert, parseRate } from "@/lib/engine/currency";
import { parseMoney } from "@/lib/engine/money";
import { displayName, nameKey } from "@/lib/names";
import { rpc } from "../db";
import { type ActionResult, FsError, failure } from "../errors";
import { requireOrganizerAction } from "../session";
import { compute, engineInput, inputsHash, loadState, toBillData } from "../state";

const uuid = z.uuid();
const key = () => crypto.randomUUID();

async function guard(outingId: string) {
  if (!uuid.safeParse(outingId).success) throw new FsError("NOT_FOUND");
  await requireOrganizerAction(outingId);
}

export async function resolveAccess(outingId: string, requestId: string, approve: boolean): Promise<ActionResult> {
  try {
    await guard(outingId);
    await rpc("resolve_access_request", { p_outing: outingId, p_request: requestId, p_approve: approve });
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

const assignSchema = z.object({ lineId: uuid, units: z.number().int().min(1).max(50), memberIds: z.array(uuid).min(1).max(30) });

/** Put an item on someone's bill (e.g. a guest without a phone). Labeled as organizer-assigned. */
export async function assignItem(outingId: string, input: z.input<typeof assignSchema>): Promise<ActionResult> {
  const parsed = assignSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Pick the item, how many, and at least one person." };
  try {
    await guard(outingId);
    await rpc("organizer_assign", {
      p_outing: outingId,
      p_line: parsed.data.lineId,
      p_units: parsed.data.units,
      p_members: [...new Set(parsed.data.memberIds)],
      p_idem: key(),
    });
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

export async function releaseAllocation(outingId: string, allocationId: string, reason: string): Promise<ActionResult> {
  try {
    await guard(outingId);
    await rpc("organizer_release", { p_outing: outingId, p_allocation: allocationId, p_reason: reason, p_idem: key() });
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

export async function setFlags(
  outingId: string,
  participantId: string,
  flags: { attended: boolean; isBirthday: boolean; isContributor: boolean },
): Promise<ActionResult> {
  try {
    await guard(outingId);
    await rpc("set_participant_flags", {
      p_outing: outingId,
      p_participant: participantId,
      p_attended: flags.attended,
      p_is_birthday: flags.isBirthday,
      p_is_contributor: flags.isContributor,
    });
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

const personSchema = z.object({
  firstName: z.string().trim().min(1, "Enter a first name.").max(60),
  lastName: z.string().trim().max(60).default(""),
  nickname: z.string().trim().max(40).default(""),
  isBirthday: z.boolean().default(false),
});

export async function addPerson(outingId: string, input: z.input<typeof personSchema>): Promise<ActionResult> {
  const parsed = personSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the name." };
  const p = parsed.data;
  try {
    await guard(outingId);
    await rpc("organizer_add_participant", {
      p_outing: outingId,
      p_first: p.firstName,
      p_last: p.lastName,
      p_nickname: p.nickname,
      p_display: displayName(p.firstName, p.lastName, p.nickname),
      p_name_key: nameKey(p.firstName, p.lastName),
      p_is_birthday: p.isBirthday,
    });
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

/**
 * Lock the bill. Recomputes everything from one consistent read and only saves
 * if the outing is still exactly the version the organizer reviewed.
 */
export async function finalize(outingId: string, reviewedVersion: number): Promise<ActionResult<{ revision: number }>> {
  try {
    await guard(outingId);
    const state = await loadState(outingId);
    if (!state) throw new FsError("NOT_FOUND");
    if (state.version !== reviewedVersion) throw new FsError("STALE");
    const input = engineInput(state, "final");
    const result = compute(state, "final");
    if (result.issues.length > 0) {
      const first = result.issues[0];
      throw new FsError(first.code === "unclaimed_units" ? "UNCLAIMED" : "NOT_RECONCILED");
    }
    const lineNames = Object.fromEntries(state.lines.map((l) => [l.id, l.name]));
    const res = await rpc<{ revision: number }>("finalize_outing", {
      p_outing: outingId,
      p_expected_version: state.version,
      p_engine_version: ENGINE_VERSION,
      p_inputs_hash: inputsHash(input),
      p_total_expected: result.expectedTotal.toString(),
      p_payload: {
        currency: result.currency,
        restaurantTotal: result.restaurantTotal.toString(),
        tipTotal: result.tipTotal.toString(),
        birthdayPool: result.birthdayPool.toString(),
        cakeTotal: result.cakeTotal.toString(),
        roundingSurplus: result.roundingSurplus.toString(),
        expectedTotal: result.expectedTotal.toString(),
        tipRateBp: state.tip_rate_bp,
        lineNames,
      },
      p_obligations: result.participants.map((p) => ({
        participant_id: p.participantId,
        amount_minor: p.owes.toString(),
        breakdown: { ...toBillData(p), lineNames },
      })),
      p_rate_id: state.rate?.id ?? null,
    });
    return { ok: true, revision: res.revision };
  } catch (e) {
    return failure(e);
  }
}

export async function reopen(outingId: string, reason: string): Promise<ActionResult> {
  try {
    await guard(outingId);
    await rpc("reopen_outing", { p_outing: outingId, p_reason: reason });
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

const paymentSchema = z.object({
  participantId: uuid,
  amount: z.string().trim().min(1),
  currency: z.enum(["USD", "LBP"]),
  method: z.enum(["cash", "transfer", "other"]),
  note: z.string().trim().max(200).default(""),
});

export async function recordPayment(outingId: string, input: z.input<typeof paymentSchema>): Promise<ActionResult> {
  const parsed = paymentSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Check the payment details." };
  const { participantId, currency, method, note } = parsed.data;
  const amount = parseMoney(parsed.data.amount, currency);
  if (amount === null || amount <= 0n) return { ok: false, error: "Enter an amount greater than zero." };
  try {
    await guard(outingId);
    const state = await loadState(outingId);
    if (!state) throw new FsError("NOT_FOUND");
    let accounting = amount;
    if (currency !== state.currency) {
      const rate = state.rate ? parseRate(state.rate.rate) : null;
      if (!rate) throw new FsError("RATE_REQUIRED");
      accounting = convert(amount, currency, state.currency, rate).amount;
    }
    await rpc("record_payment", {
      p_outing: outingId,
      p_participant: participantId,
      p_amount: amount.toString(),
      p_currency: currency,
      p_amount_accounting: accounting.toString(),
      p_rate_id: currency !== state.currency ? state.rate?.id : null,
      p_method: method,
      p_note: note,
    });
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

export async function voidPayment(outingId: string, paymentId: string, reason: string): Promise<ActionResult> {
  try {
    await guard(outingId);
    await rpc("void_payment", { p_outing: outingId, p_payment: paymentId, p_reason: reason });
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}
