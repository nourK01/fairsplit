"use server";

import { redirect } from "next/navigation";
import { convert, parseRate } from "@/lib/engine/currency";
import { displayName, nameKey } from "@/lib/names";
import {
  type DetailsInput,
  detailsSchema,
  firstIssue,
  type MoneyInput,
  moneySchema,
  type PeopleInput,
  peopleSchema,
  percentToBp,
  type ReceiptInput,
  receiptSchema,
  toMinor,
} from "@/lib/setup-schemas";
import { hashSecret, pinProblem, randomToken, sha256, generateRecoveryCode, normalizeRecoveryCode } from "../crypto";
import { db, rpc } from "../db";
import { type ActionResult, FsError, failure } from "../errors";
import { clientIp, newSessionToken, requireOrganizerAction, setOrganizerCookie, siteOrigin } from "../session";

const invalid = (error: string): ActionResult => ({ ok: false, error });

// ---------------------------------------------------------------- step 1

/** Create a draft outing and sign this device in as its organizer. */
export async function createOuting(input: DetailsInput): Promise<ActionResult> {
  const parsed = detailsSchema.safeParse(input);
  if (!parsed.success) return invalid(firstIssue(parsed.error));
  let outingId: string;
  try {
    const allowed = await rpc<boolean>("hit_rate_limit", {
      p_key: `create:${await clientIp()}`,
      p_limit: 20,
      p_window_seconds: 3600,
    });
    if (!allowed) throw new FsError("RATE_LIMITED");
    const session = newSessionToken();
    const res = await rpc<{ outing_id: string }>("create_outing_draft", {
      p_slug: randomToken(16), // 22 chars, 128 bits
      p_admin_key_hash: sha256(randomToken()), // placeholder; replaced when published
      p_title: parsed.data.title,
      p_date: parsed.data.celebrationDate,
      p_place: parsed.data.placeName,
      p_expected: parsed.data.expectedAttendees,
      p_session_hash: session.hash,
      p_session_expires: session.expiresAt.toISOString(),
    });
    outingId = res.outing_id;
    await setOrganizerCookie(outingId, session.token);
  } catch (e) {
    return failure(e);
  }
  redirect(`/o/${outingId}/setup/people`);
}

export async function saveDetails(outingId: string, input: DetailsInput): Promise<ActionResult> {
  const parsed = detailsSchema.safeParse(input);
  if (!parsed.success) return invalid(firstIssue(parsed.error));
  try {
    await requireOrganizerAction(outingId);
    await rpc("save_outing_details", {
      p_outing: outingId,
      p_title: parsed.data.title,
      p_date: parsed.data.celebrationDate,
      p_place: parsed.data.placeName,
      p_expected: parsed.data.expectedAttendees,
    });
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

// ---------------------------------------------------------------- step 2

export async function savePeople(outingId: string, input: PeopleInput): Promise<ActionResult> {
  const parsed = peopleSchema.safeParse(input);
  if (!parsed.success) return invalid(firstIssue(parsed.error));
  const { people, cakeCurrency } = parsed.data;
  if (!people.some((p) => p.isBirthday)) return invalid("Add at least one birthday guest.");
  const cake = parsed.data.cake === "" ? 0n : toMinor(parsed.data.cake, cakeCurrency);
  if (cake === null) return invalid("The cake price doesn't look right.");

  // Same name twice needs a nickname — check here for a precise message.
  const seen = new Map<string, string>();
  for (const p of people) {
    const k = `${nameKey(p.firstName, p.lastName)}|${nameKey(p.nickname)}`;
    if (seen.has(k)) {
      return invalid(`There are two people called "${displayName(p.firstName, p.lastName)}". Add a nickname to tell them apart.`);
    }
    seen.set(k, p.firstName);
  }

  try {
    await requireOrganizerAction(outingId);
    await rpc("save_setup_people", {
      p_outing: outingId,
      p_people: people.map((p) => ({
        id: p.id ?? null,
        first_name: p.firstName,
        last_name: p.lastName,
        nickname: p.nickname,
        display_name: displayName(p.firstName, p.lastName, p.nickname),
        name_key: nameKey(p.firstName, p.lastName),
        is_birthday: p.isBirthday,
      })),
      p_cake_amount: cake.toString(),
      p_cake_currency: cakeCurrency,
    });
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

// ---------------------------------------------------------------- rate

/** Confirm "1 USD = rate LBP" (e.g. "89000"). */
export async function confirmRate(outingId: string, rate: string): Promise<ActionResult<{ rate: string }>> {
  const r = parseRate(rate);
  if (!r) return invalid("Enter the rate as LBP per 1 USD, e.g. 89000.") as ActionResult<{ rate: string }>;
  const normalized = rate.trim().replace(/[,\s]/g, "");
  try {
    await requireOrganizerAction(outingId);
    await rpc("set_exchange_rate", { p_outing: outingId, p_rate: normalized });
    return { ok: true, rate: normalized };
  } catch (e) {
    return failure(e);
  }
}

// ---------------------------------------------------------------- step 3

async function activeRate(outingId: string): Promise<string | null> {
  const { data } = await db()
    .from("exchange_rate")
    .select("rate::text")
    .eq("outing_id", outingId)
    .is("superseded_at", null)
    .maybeSingle();
  return (data as { rate: string } | null)?.rate ?? null;
}

export async function saveReceipt(outingId: string, input: ReceiptInput): Promise<ActionResult> {
  const parsed = receiptSchema.safeParse(input);
  if (!parsed.success) return invalid(firstIssue(parsed.error));
  const { currency, lines, adjustments } = parsed.data;

  const printed = parsed.data.printedTotal === "" ? null : toMinor(parsed.data.printedTotal, currency);
  if (parsed.data.printedTotal !== "" && printed === null) return invalid("The printed total doesn't look right.");

  try {
    await requireOrganizerAction(outingId);
    const needsRate = lines.some((l) => l.currency !== currency);
    const rateText = needsRate ? await activeRate(outingId) : null;
    const rate = rateText ? parseRate(rateText) : null;
    if (needsRate && !rate) return invalid("Some items are in another currency. Confirm the exchange rate first.");

    const lineRows = [];
    for (const [i, l] of lines.entries()) {
      const total = toMinor(l.lineTotal, l.currency);
      if (total === null) return invalid(`Line ${i + 1} (“${l.name}”): the total doesn't look right.`);
      const unit = l.unitPrice === "" ? null : toMinor(l.unitPrice, l.currency);
      if (l.unitPrice !== "" && unit === null) return invalid(`Line ${i + 1} (“${l.name}”): the price doesn't look right.`);
      const conv = l.currency === currency ? null : convert(total, l.currency, currency, rate!);
      lineRows.push({
        name: l.name,
        category: l.category,
        quantity: l.quantity,
        orig_currency: l.currency,
        orig_unit_minor: unit?.toString() ?? null,
        orig_line_total_minor: total.toString(),
        line_total_minor: (conv?.amount ?? total).toString(),
        conversion_residue: conv && conv.residueNum !== 0n ? `${conv.residueNum}/${conv.residueDen}` : null,
        is_cake: l.isCake,
      });
    }

    const adjRows = [];
    for (const a of adjustments) {
      const amount = toMinor(a.amount, currency);
      if (amount === null) return invalid(`“${a.label}”: the amount doesn't look right.`);
      adjRows.push({
        kind: a.kind,
        label: a.label,
        amount_minor: (a.kind === "discount" ? -amount : amount).toString(),
        treatment: a.includedInPrices ? "included_in_prices" : "additive",
        rule: a.rule,
      });
    }

    await rpc("save_receipt_draft", {
      p_outing: outingId,
      p_currency: currency,
      p_printed_total: printed?.toString() ?? null,
      p_lines: lineRows,
      p_adjustments: adjRows,
    });
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

export async function confirmReceipt(outingId: string): Promise<ActionResult> {
  try {
    await requireOrganizerAction(outingId);
    await rpc("confirm_receipt", { p_outing: outingId });
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

export async function unlockReceipt(outingId: string): Promise<ActionResult> {
  try {
    await requireOrganizerAction(outingId);
    await rpc("reopen_receipt_draft", { p_outing: outingId });
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

// ---------------------------------------------------------------- step 4

export async function saveMoney(outingId: string, input: MoneyInput): Promise<ActionResult> {
  const parsed = moneySchema.safeParse(input);
  if (!parsed.success) return invalid(firstIssue(parsed.error));
  const bp = percentToBp(parsed.data.tipPercent);
  if (bp === null) return invalid("Enter the tip as a percentage, e.g. 10 or 12.5.");
  try {
    await requireOrganizerAction(outingId);
    await rpc("save_money_settings", {
      p_outing: outingId,
      p_tip_rate_bp: bp,
      p_lbp_payment_unit: parsed.data.lbpPaymentUnit,
      p_rules: parsed.data.rules,
    });
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

// ---------------------------------------------------------------- step 5

export interface PublishResult {
  guestLink: string;
  organizerLink: string;
  recoveryCode: string;
}

/**
 * Set the PIN, mint the organizer link and recovery code, and open the outing.
 * The organizer link and recovery code are returned exactly once.
 */
export async function publishOuting(outingId: string, pin: string, pinAgain: string): Promise<ActionResult<PublishResult>> {
  const problem = pinProblem(pin);
  if (problem) return invalid(problem) as ActionResult<PublishResult>;
  if (pin !== pinAgain) return invalid("The two PINs don't match.") as ActionResult<PublishResult>;
  try {
    await requireOrganizerAction(outingId);
    const adminKey = randomToken(16);
    const recoveryCode = generateRecoveryCode();
    const [pinHash, recoveryHash] = await Promise.all([
      hashSecret(pin),
      hashSecret(normalizeRecoveryCode(recoveryCode)),
    ]);
    await rpc("publish_outing", {
      p_outing: outingId,
      p_pin_hash: pinHash,
      p_recovery_hash: recoveryHash,
      p_admin_key_hash: sha256(adminKey),
    });
    const { data } = await db().from("outing").select("public_slug").eq("id", outingId).single();
    const origin = await siteOrigin();
    return {
      ok: true,
      guestLink: `${origin}/j/${(data as { public_slug: string }).public_slug}`,
      organizerLink: `${origin}/o/${outingId}/login#k=${adminKey}`,
      recoveryCode,
    };
  } catch (e) {
    return failure(e);
  }
}
