/**
 * Every amount is shown in US dollars with Lebanese pounds right next to it.
 * Dollars are authoritative; the LBP figure is the dollar amount at the
 * outing's confirmed rate, rounded to the nearest 1,000 LBP (marked ≈),
 * unless the exact original LBP amount from the receipt is known.
 */
import { convert, parseRate } from "./engine/currency";
import { formatMoney } from "./engine/money";

export function lbpFor(usdMinor: bigint, rate: string | null): bigint | null {
  const r = rate ? parseRate(rate) : null;
  if (!r) return null;
  const exact = convert(usdMinor, "USD", "LBP", r).amount;
  const sign = exact < 0n ? -1n : 1n;
  const a = exact * sign;
  return sign * (((a + 500n) / 1000n) * 1000n);
}

/** "$10.06 · ≈ 900,000 LBP" (or just dollars when no rate is set). */
export function dualText(usdMinor: bigint, rate: string | null, exactLbp?: bigint | null): string {
  const usd = formatMoney(usdMinor, "USD");
  if (exactLbp != null) return `${usd} · ${formatMoney(exactLbp, "LBP")}`;
  const lbp = lbpFor(usdMinor, rate);
  return lbp === null ? usd : `${usd} · ≈ ${formatMoney(lbp, "LBP")}`;
}
