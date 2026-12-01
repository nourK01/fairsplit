import { abs, sum } from "./money";
import type { EngineAdjustment, EngineLine } from "./types";

export type ReconcileStatus = "match" | "small_difference" | "mismatch";

export interface ReceiptReconciliation {
  computedTotal: bigint;
  printedTotal: bigint;
  /** computed − printed. Zero is required before the receipt can be confirmed. */
  difference: bigint;
  status: ReconcileStatus;
}

/**
 * Compare the digital receipt with the printed total.
 * "small_difference" (≤ smallDiffThreshold minor units) hints at rounding, but
 * still must be fixed or explicitly accepted as a visible adjustment.
 */
export function reconcileReceipt(
  lines: readonly EngineLine[],
  adjustments: readonly EngineAdjustment[],
  printedTotal: bigint,
  smallDiffThreshold: bigint,
): ReceiptReconciliation {
  const computedTotal =
    sum(lines.map((l) => l.lineTotal)) +
    sum(adjustments.filter((a) => a.treatment === "additive").map((a) => a.amount));
  const difference = computedTotal - printedTotal;
  const status: ReconcileStatus =
    difference === 0n
      ? "match"
      : abs(difference) <= smallDiffThreshold
        ? "small_difference"
        : "mismatch";
  return { computedTotal, printedTotal, difference, status };
}
