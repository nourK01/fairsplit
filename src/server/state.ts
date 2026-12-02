import "server-only";
import { createHash } from "node:crypto";
import { computeOuting } from "@/lib/engine/compute";
import { convert, parseRate } from "@/lib/engine/currency";
import type { Currency } from "@/lib/engine/money";
import type { EngineInput, EngineResult, ParticipantResult } from "@/lib/engine/types";
import { rpc } from "./db";

/** Shape returned by the outing_state() SQL function (one consistent read). */
export interface OutingState {
  id: string;
  public_slug: string;
  title: string;
  celebration_date: string;
  place_name: string;
  expected_attendees: number;
  status: "draft" | "open" | "finalized" | "reopened" | "archived";
  version: number;
  current_revision: number;
  currency: Currency;
  tip_rate_bp: number;
  cake_amount_minor: string;
  cake_currency: Currency;
  cake_source: "separate" | "receipt_line" | "none";
  lbp_payment_unit: string;
  rate: { id: string; rate: string } | null;
  receipt_status: "draft" | "confirmed";
  printed_total_minor: string | null;
  participants: {
    id: string;
    display_name: string;
    first_name: string;
    is_birthday: boolean;
    is_contributor: boolean;
    attended: boolean;
    source: "prefilled" | "self_joined" | "organizer_added";
    progress: "invited" | "joined" | "done";
    joined: boolean;
  }[];
  lines: {
    id: string;
    name: string;
    category: "food" | "drink" | "shisha" | "dessert" | "other";
    quantity: number;
    line_total_minor: string;
    is_cake: boolean;
    reserved_units: number;
    allocated_units: number;
  }[];
  adjustments: {
    id: string;
    kind: "tax" | "service_charge" | "discount" | "printed_tip" | "other";
    label: string;
    amount_minor: string;
    treatment: "additive" | "included_in_prices";
    scope: "receipt" | "line";
    line_id: string | null;
    rule: "proportional" | "equal" | "manual";
    manual_shares: Record<string, string> | null;
  }[];
  allocations: {
    id: string;
    line_id: string;
    units: number;
    kind: "solo" | "shared";
    source: "guest" | "organizer";
    status: "pending" | "rejected" | "confirmed" | "organizer_assigned";
    initiator_id: string | null;
    supersedes_id: string | null;
    expires_at: string | null;
    hold_until: string | null;
    created_at: string;
    members: { participant_id: string; response: string }[];
  }[];
  access_requests: { id: string; participant_id: string; created_at: string }[];
}

export async function loadState(outingId: string): Promise<OutingState | null> {
  return rpc<OutingState | null>("outing_state", { p_outing: outingId });
}

/** The separately bought cake in the accounting currency (0 if none). */
export function separateCakeMinor(s: OutingState): bigint {
  if (s.cake_source !== "separate") return 0n;
  const cake = BigInt(s.cake_amount_minor);
  if (cake === 0n || s.cake_currency === s.currency) return cake;
  const rate = s.rate ? parseRate(s.rate.rate) : null;
  if (!rate) return 0n; // publish requires a rate, so this only happens in drafts
  return convert(cake, s.cake_currency, s.currency, rate).amount;
}

export function engineInput(s: OutingState, mode: "estimate" | "final"): EngineInput {
  return {
    outingId: s.id,
    currency: s.currency,
    participants: s.participants.map((p) => ({
      id: p.id,
      isBirthday: p.is_birthday,
      isContributor: p.is_contributor,
      attended: p.attended,
    })),
    lines: s.lines.map((l) => ({
      id: l.id,
      quantity: l.quantity,
      lineTotal: BigInt(l.line_total_minor),
      isCake: l.is_cake,
    })),
    // Only allocations that are actually costs: confirmed or organizer-assigned.
    allocations: s.allocations
      .filter((a) => a.status === "confirmed" || a.status === "organizer_assigned")
      .map((a) => ({ id: a.id, lineId: a.line_id, units: a.units, memberIds: a.members.map((m) => m.participant_id) })),
    adjustments: s.adjustments.map((a) => ({
      id: a.id,
      kind: a.kind,
      label: a.label,
      amount: BigInt(a.amount_minor),
      treatment: a.treatment,
      scope: a.scope,
      lineId: a.line_id ?? undefined,
      rule: a.rule,
      manualShares: a.manual_shares
        ? Object.fromEntries(Object.entries(a.manual_shares).map(([k, v]) => [k, BigInt(v)]))
        : undefined,
    })),
    tipRateBp: s.tip_rate_bp,
    separateCake: separateCakeMinor(s),
    paymentUnit: s.currency === "LBP" ? BigInt(s.lbp_payment_unit) : 1n,
    mode,
  };
}

export function compute(s: OutingState, mode: "estimate" | "final"): EngineResult {
  return computeOuting(engineInput(s, mode));
}

/** Stable fingerprint of the engine inputs, stored with each finalized snapshot. */
export function inputsHash(input: EngineInput): string {
  return createHash("sha256")
    .update(JSON.stringify(input, (_k, v) => (typeof v === "bigint" ? v.toString() : v)))
    .digest("hex");
}

// ---------------------------------------------------------------- serialization
/** ParticipantResult with bigints as strings — safe for JSON and the browser. */
export interface BillData {
  participantId: string;
  isBirthday: boolean;
  isContributor: boolean;
  items: { lineId: string; allocationId: string | null; units: number; sharedWith: number; amount: string }[];
  grossConsumption: string;
  discount: string;
  netConsumption: string;
  charges: { adjustmentId: string; kind: string; label: string; amount: string }[];
  chargesTotal: string;
  tip: string;
  restaurantCost: string;
  birthdayShare: string;
  cakeShare: string;
  rounding: string;
  owes: string;
  /** Present on finalized snapshots so a bill can be shown without the receipt. */
  lineNames?: Record<string, string>;
}

export function toBillData(p: ParticipantResult): BillData {
  return {
    participantId: p.participantId,
    isBirthday: p.isBirthday,
    isContributor: p.isContributor,
    items: p.items.map((i) => ({ ...i, amount: i.amount.toString() })),
    grossConsumption: p.grossConsumption.toString(),
    discount: p.discount.toString(),
    netConsumption: p.netConsumption.toString(),
    charges: p.charges.map((c) => ({ ...c, amount: c.amount.toString() })),
    chargesTotal: p.chargesTotal.toString(),
    tip: p.tip.toString(),
    restaurantCost: p.restaurantCost.toString(),
    birthdayShare: p.birthdayShare.toString(),
    cakeShare: p.cakeShare.toString(),
    rounding: p.rounding.toString(),
    owes: p.owes.toString(),
  };
}
