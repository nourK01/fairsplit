/**
 * Receipts may be printed in LBP (or mix currencies) but every outing is
 * accounted in US dollars. This converts a receipt into exact USD cents:
 *
 *  - amounts already in USD are kept as-is;
 *  - all LBP amounts are converted as ONE group (positives and discounts
 *    separately) and the group's dollar total is apportioned back over the
 *    lines by their LBP weights — so the dollar lines add up exactly to the
 *    converted LBP total, with no per-line rounding drift;
 *  - the printed total, when it matches the items, becomes exactly the sum of
 *    the dollar lines, so a receipt that adds up in LBP also adds up in USD.
 *
 * Shared by the editor (live preview) and the server (authoritative save).
 */
import { apportion } from "./engine/apportion";
import { convert, type LbpPerUsdRate } from "./engine/currency";
import type { Currency } from "./engine/money";

export interface ReceiptMoneyInput {
  /** Currency the receipt's total (and charges) are printed in. */
  receiptCurrency: Currency;
  lines: { currency: Currency; total: bigint }[];
  /** Signed, in the receipt currency (discounts negative). Included-in-price charges excluded. */
  adjustments: bigint[];
  printedTotal: bigint | null;
}

export interface ReceiptMoneyResult {
  linesUsd: bigint[];
  adjustmentsUsd: bigint[];
  /** Sum of all items and charges, in the receipt's own currency. */
  computedInReceiptCurrency: bigint;
  /** printed − computed in the receipt currency (null without a printed total). */
  difference: bigint | null;
  /** Printed total in USD (exactly the dollar sum when the receipt adds up). */
  printedUsd: bigint | null;
}

export function receiptToUsd(input: ReceiptMoneyInput, rate: LbpPerUsdRate | null): ReceiptMoneyResult {
  const needRate = input.receiptCurrency === "LBP" || input.lines.some((l) => l.currency === "LBP");
  if (needRate && !rate) throw new Error("rate_required");

  // ---- check in the receipt's own currency
  const toReceipt = (v: bigint, from: Currency) =>
    from === input.receiptCurrency ? v : convert(v, from, input.receiptCurrency, rate!).amount;
  const computed =
    input.lines.reduce((s, l) => s + toReceipt(l.total, l.currency), 0n) + input.adjustments.reduce((s, a) => s + a, 0n);
  const difference = input.printedTotal === null ? null : input.printedTotal - computed;

  // ---- convert to USD
  const linesUsd = input.lines.map((l) => (l.currency === "USD" ? l.total : 0n));
  const adjustmentsUsd = input.adjustments.map((a) => (input.receiptCurrency === "USD" ? a : 0n));

  type Entry = { key: string; lbp: bigint; set: (usd: bigint) => void };
  const lbpEntries: Entry[] = [];
  input.lines.forEach((l, i) => {
    if (l.currency === "LBP") lbpEntries.push({ key: `l${i}`, lbp: l.total, set: (v) => (linesUsd[i] = v) });
  });
  if (input.receiptCurrency === "LBP") {
    input.adjustments.forEach((a, i) => lbpEntries.push({ key: `a${i}`, lbp: a, set: (v) => (adjustmentsUsd[i] = v) }));
  }
  for (const sign of [1n, -1n]) {
    const group = lbpEntries.filter((e) => (sign > 0n ? e.lbp > 0n : e.lbp < 0n));
    if (group.length === 0) continue;
    const totalLbp = group.reduce((s, e) => s + e.lbp * sign, 0n);
    const totalUsd = convert(totalLbp, "LBP", "USD", rate!).amount;
    const shares = apportion(totalUsd, group.map((e) => ({ key: e.key, weight: e.lbp * sign })), "receipt-fx");
    for (const e of group) e.set(shares.get(e.key)! * sign);
  }

  const usdSum = linesUsd.reduce((s, v) => s + v, 0n) + adjustmentsUsd.reduce((s, v) => s + v, 0n);
  let printedUsd: bigint | null = null;
  if (input.printedTotal !== null) {
    printedUsd =
      difference === 0n
        ? usdSum
        : input.receiptCurrency === "USD"
          ? input.printedTotal
          : convert(input.printedTotal, "LBP", "USD", rate!).amount;
  }
  return { linesUsd, adjustmentsUsd, computedInReceiptCurrency: computed, difference, printedUsd };
}
