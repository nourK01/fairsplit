import "server-only";
import type { Currency } from "@/lib/engine/money";
import { itemName } from "@/lib/names";
import type { EngineIssue } from "@/lib/engine/types";
import { db, must } from "./db";
import { type BillData, compute, type OutingState, toBillData } from "./state";

export type DashboardIssue =
  | { kind: "unclaimed"; blocking: true; lineId: string; lineName: string; units: number; available: number }
  | { kind: "pending_share"; blocking: true; allocationId: string; lineName: string; units: number; waitingFor: string[]; declinedBy: string[] }
  | { kind: "disputed"; blocking: true; allocationId: string; lineName: string; who: string[] }
  | { kind: "engine"; blocking: true; message: string }
  | { kind: "access"; blocking: false; requestId: string; name: string }
  | { kind: "not_joined"; blocking: false; participantId: string; name: string }
  | { kind: "unacknowledged"; blocking: false; allocationId: string; lineName: string; who: string[] };

export interface PersonRow {
  id: string;
  name: string;
  isBirthday: boolean;
  isContributor: boolean;
  attended: boolean;
  joined: boolean;
  progress: "invited" | "joined" | "done";
  hasItems: boolean;
  estimate: BillData | null;
  final: string | null;
  previousFinal: string | null;
  paid: string;
}

export interface PaymentRow {
  id: string;
  participantId: string;
  amountMinor: string;
  currency: Currency;
  amountAccountingMinor: string;
  method: string;
  note: string;
  recordedAt: string;
  voided: boolean;
  voidReason: string | null;
}

export interface Dashboard {
  outing: {
    id: string;
    slug: string;
    title: string;
    placeName: string;
    status: OutingState["status"];
    version: number;
    revision: number;
    currency: Currency;
    tipRateBp: number;
    rate: { id: string; rate: string } | null;
    expectedAttendees: number;
  };
  issues: DashboardIssue[];
  people: PersonRow[];
  lines: {
    id: string;
    name: string;
    quantity: number;
    available: number;
    unclaimed: number;
    lineTotalMinor: string;
    isCake: boolean;
    allocations: { id: string; units: number; status: string; source: string; members: { name: string; response: string }[] }[];
  }[];
  totals: {
    restaurantTotal: string;
    tipTotal: string;
    cakeTotal: string;
    roundingSurplus: string;
    expectedTotal: string;
    claimedOfReceipt: string;
    receiptTotal: string;
  };
  final: { revision: number; total: string; finalizedAt: string | null; reopenReason: string | null } | null;
  payments: PaymentRow[];
}

function engineMessage(i: EngineIssue): string {
  if (i.code === "no_contributors") return "Nobody is set to cover the birthday costs. Mark at least one person as contributing.";
  if (i.code === "cake_counted_twice") return "The cake is counted twice (on the receipt and entered separately).";
  return i.message;
}

export async function loadDashboard(state: OutingState): Promise<Dashboard> {
  const nameOf = new Map(state.participants.map((p) => [p.id, p.display_name]));
  const lineName = new Map(state.lines.map((l) => [l.id, itemName(l.name)]));
  const estimate = compute(state, "estimate");
  const estimateOf = new Map(estimate.participants.map((p) => [p.participantId, toBillData(p)]));

  // ---- finalized snapshots (current + previous) and payments
  let final: Dashboard["final"] = null;
  const finalOf = new Map<string, string>();
  const previousOf = new Map<string, string>();
  if (state.current_revision > 0) {
    const snaps = (await must(
      db()
        .from("calculation_snapshot")
        .select("id, revision, total_expected_minor::text, created_at, participant_obligation(participant_id, amount_minor::text)")
        .eq("outing_id", state.id)
        .gte("revision", state.current_revision - 1)
        .order("revision", { ascending: false }),
    )) as unknown as {
      id: string;
      revision: number;
      total_expected_minor: string;
      created_at: string;
      participant_obligation: { participant_id: string; amount_minor: string }[];
    }[];
    const current = snaps.find((s) => s.revision === state.current_revision);
    const previous = snaps.find((s) => s.revision === state.current_revision - 1);
    const { data: rev } = await db()
      .from("finalization_revision")
      .select("reopen_reason")
      .eq("outing_id", state.id)
      .eq("revision", state.current_revision)
      .maybeSingle();
    if (current) {
      final = {
        revision: current.revision,
        total: current.total_expected_minor,
        finalizedAt: current.created_at,
        reopenReason: (rev as { reopen_reason: string | null } | null)?.reopen_reason ?? null,
      };
      for (const o of current.participant_obligation) finalOf.set(o.participant_id, o.amount_minor);
    }
    if (previous) for (const o of previous.participant_obligation) previousOf.set(o.participant_id, o.amount_minor);
  }

  const payments = ((await must(
    db()
      .from("payment")
      .select("id, participant_id, amount_minor::text, currency, amount_accounting_minor::text, method, note, recorded_at, voided_at, void_reason")
      .eq("outing_id", state.id)
      .order("recorded_at"),
  )) as unknown as Record<string, string | null>[]).map((p) => ({
    id: p.id!,
    participantId: p.participant_id!,
    amountMinor: p.amount_minor!,
    currency: p.currency as Currency,
    amountAccountingMinor: p.amount_accounting_minor!,
    method: p.method!,
    note: p.note ?? "",
    recordedAt: p.recorded_at!,
    voided: p.voided_at !== null,
    voidReason: p.void_reason,
  }));
  const paidOf = new Map<string, bigint>();
  for (const p of payments) {
    if (!p.voided) paidOf.set(p.participantId, (paidOf.get(p.participantId) ?? 0n) + BigInt(p.amountAccountingMinor));
  }

  // ---- issues
  const issues: DashboardIssue[] = [];
  for (const l of state.lines) {
    if (l.is_cake) continue;
    const unclaimed = l.quantity - l.allocated_units;
    if (unclaimed > 0) {
      issues.push({
        kind: "unclaimed",
        blocking: true,
        lineId: l.id,
        lineName: itemName(l.name),
        units: unclaimed,
        available: l.quantity - l.allocated_units - l.reserved_units,
      });
    }
  }
  for (const a of state.allocations) {
    if (a.status === "pending" || a.status === "rejected") {
      issues.push({
        kind: "pending_share",
        blocking: true,
        allocationId: a.id,
        lineName: lineName.get(a.line_id) ?? "Item",
        units: a.units,
        waitingFor: a.members.filter((m) => m.response === "pending").map((m) => nameOf.get(m.participant_id) ?? "?"),
        declinedBy: a.members.filter((m) => m.response === "declined").map((m) => nameOf.get(m.participant_id) ?? "?"),
      });
    }
    if (a.status === "organizer_assigned") {
      const disputed = a.members.filter((m) => m.response === "disputed").map((m) => nameOf.get(m.participant_id) ?? "?");
      const unack = a.members.filter((m) => m.response === "assigned").map((m) => nameOf.get(m.participant_id) ?? "?");
      if (disputed.length) issues.push({ kind: "disputed", blocking: true, allocationId: a.id, lineName: lineName.get(a.line_id) ?? "Item", who: disputed });
      else if (unack.length) issues.push({ kind: "unacknowledged", blocking: false, allocationId: a.id, lineName: lineName.get(a.line_id) ?? "Item", who: unack });
    }
  }
  for (const i of estimate.issues) issues.push({ kind: "engine", blocking: true, message: engineMessage(i) });
  for (const r of state.access_requests) {
    issues.push({ kind: "access", blocking: false, requestId: r.id, name: nameOf.get(r.participant_id) ?? "Someone" });
  }
  const withItems = new Set(state.allocations.flatMap((a) => a.members.map((m) => m.participant_id)));
  for (const p of state.participants) {
    if (p.attended && !p.is_birthday && !p.joined && !withItems.has(p.id) && p.progress === "invited") {
      issues.push({ kind: "not_joined", blocking: false, participantId: p.id, name: p.display_name });
    }
  }

  const claimed = state.lines
    .filter((l) => !l.is_cake)
    .reduce((s, l) => s + (BigInt(l.line_total_minor) * BigInt(l.allocated_units)) / BigInt(l.quantity), 0n);

  return {
    outing: {
      id: state.id,
      slug: state.public_slug,
      title: state.title,
      placeName: state.place_name,
      status: state.status,
      version: state.version,
      revision: state.current_revision,
      currency: state.currency,
      tipRateBp: state.tip_rate_bp,
      rate: state.rate,
      expectedAttendees: state.expected_attendees,
    },
    issues,
    people: state.participants.map((p) => ({
      id: p.id,
      name: p.display_name,
      isBirthday: p.is_birthday,
      isContributor: p.is_contributor,
      attended: p.attended,
      joined: p.joined,
      progress: p.progress,
      hasItems: withItems.has(p.id),
      estimate: estimateOf.get(p.id) ?? null,
      final: finalOf.get(p.id) ?? null,
      previousFinal: previousOf.get(p.id) ?? null,
      paid: (paidOf.get(p.id) ?? 0n).toString(),
    })),
    lines: state.lines.map((l) => ({
      id: l.id,
      name: l.name,
      quantity: l.quantity,
      available: l.quantity - l.allocated_units - l.reserved_units,
      unclaimed: l.quantity - l.allocated_units,
      lineTotalMinor: l.line_total_minor,
      isCake: l.is_cake,
      allocations: state.allocations
        .filter((a) => a.line_id === l.id)
        .map((a) => ({
          id: a.id,
          units: a.units,
          status: a.status,
          source: a.source,
          members: a.members.map((m) => ({ name: nameOf.get(m.participant_id) ?? "?", response: m.response })),
        })),
    })),
    totals: {
      restaurantTotal: estimate.restaurantTotal.toString(),
      tipTotal: estimate.tipTotal.toString(),
      cakeTotal: estimate.cakeTotal.toString(),
      roundingSurplus: estimate.roundingSurplus.toString(),
      expectedTotal: estimate.expectedTotal.toString(),
      claimedOfReceipt: claimed.toString(),
      receiptTotal: state.lines.filter((l) => !l.is_cake).reduce((s, l) => s + BigInt(l.line_total_minor), 0n).toString(),
    },
    final,
    payments,
  };
}
