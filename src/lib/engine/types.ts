import type { Currency } from "./money";

/** Pseudo-participant receiving cake lines that appear on the receipt. */
export const CAKE_ID = "__cake__";
/** Pseudo-participant receiving unclaimed units (estimate mode only). */
export const UNCLAIMED_ID = "__unclaimed__";

export interface EngineParticipant {
  id: string;
  isBirthday: boolean;
  /** Non-birthday attendees default to true; organizer may switch off. */
  isContributor: boolean;
  /** Prefilled people who did not come are excluded from every split. */
  attended: boolean;
}

/** A receipt line, already converted into the accounting currency. */
export interface EngineLine {
  id: string;
  quantity: number;
  /** Authoritative line total in accounting minor units. */
  lineTotal: bigint;
  /** Birthday cake printed on the receipt: not claimable, not tipped. */
  isCake?: boolean;
}

/**
 * A counted allocation of `units` of a line among `memberIds` (equal split).
 * Only CONFIRMED and ORGANIZER_ASSIGNED allocations should be passed in;
 * pending/rejected reservations are not costs yet.
 */
export interface EngineAllocation {
  id: string;
  lineId: string;
  units: number;
  memberIds: string[];
}

export type AdjustmentKind =
  | "tax"
  | "service_charge"
  | "discount"
  | "printed_tip"
  | "other";

export type AllocationRule = "proportional" | "equal" | "manual";

export interface EngineAdjustment {
  id: string;
  kind: AdjustmentKind;
  label: string;
  /** Signed: discounts are negative. Accounting minor units. */
  amount: bigint;
  /** "included_in_prices" adjustments are informational and never allocated. */
  treatment: "additive" | "included_in_prices";
  scope: "receipt" | "line";
  lineId?: string;
  rule: AllocationRule;
  /** Required when rule = "manual": participantId → amount; must sum to amount. */
  manualShares?: Record<string, bigint>;
}

export interface EngineInput {
  outingId: string;
  currency: Currency;
  participants: EngineParticipant[];
  lines: EngineLine[];
  allocations: EngineAllocation[];
  adjustments: EngineAdjustment[];
  /** Additional tip in basis points (1000 = 10%). */
  tipRateBp: number;
  /** Separately bought cake, in accounting minor units (0 if none). */
  separateCake: bigint;
  /** Smallest payment unit in minor units (USD 1 cent, LBP 1000). */
  paymentUnit: bigint;
  /** "estimate" tolerates unclaimed units; "final" refuses them. */
  mode: "estimate" | "final";
}

export interface ItemPortion {
  lineId: string;
  allocationId: string | null;
  units: number;
  /** Number of people sharing this allocation (1 = solo). */
  sharedWith: number;
  amount: bigint;
}

export interface ChargeShare {
  adjustmentId: string;
  kind: AdjustmentKind;
  label: string;
  amount: bigint;
}

export interface ParticipantResult {
  participantId: string;
  isBirthday: boolean;
  isContributor: boolean;
  items: ItemPortion[];
  /** Σ items before discounts. */
  grossConsumption: bigint;
  /** Signed (≤ 0) share of discounts. */
  discount: bigint;
  /** gross + discount; the base for proportional charges and the tip. */
  netConsumption: bigint;
  charges: ChargeShare[];
  chargesTotal: bigint;
  tip: bigint;
  /** net + charges + tip: what this person's own consumption cost. */
  restaurantCost: bigint;
  birthdayShare: bigint;
  cakeShare: bigint;
  /** Payment-unit rounding adjustment (can be ±). */
  rounding: bigint;
  /** Final amount payable. Always 0 for birthday guests. */
  owes: bigint;
}

export type EngineIssueCode =
  | "unclaimed_units"
  | "over_allocated"
  | "unknown_line"
  | "unknown_participant"
  | "allocation_on_cake_line"
  | "empty_allocation"
  | "manual_shares_mismatch"
  | "no_contributors"
  | "no_allocation_base"
  | "cake_counted_twice"
  | "invalid_input";

export interface EngineIssue {
  code: EngineIssueCode;
  message: string;
  ref?: string;
}

export interface EngineResult {
  currency: Currency;
  mode: "estimate" | "final";
  participants: ParticipantResult[];
  /** Restaurant cost of units nobody has claimed yet (estimate mode). */
  unclaimedCost: bigint;
  unclaimedUnits: { lineId: string; units: number }[];
  /** Σ line totals + additive adjustments (what the restaurant charged). */
  restaurantTotal: bigint;
  tipTotal: bigint;
  birthdayPool: bigint;
  /** Separately bought cake only (a cake line on the receipt is inside restaurantTotal). */
  cakeTotal: bigint;
  /** Extra collected because the total was rounded up to the payment unit. */
  roundingSurplus: bigint;
  /** restaurantTotal + tipTotal + cakeTotal + roundingSurplus. */
  expectedTotal: bigint;
  /** Σ participants' owes. */
  obligationsTotal: bigint;
  /** Blocking problems. In "final" mode the result is only valid if empty. */
  issues: EngineIssue[];
}
