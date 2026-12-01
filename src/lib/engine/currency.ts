import { type Currency, roundDiv } from "./money";

/**
 * An exchange rate expressed exactly as a rational number:
 *   1 USD = (num / den) LBP.
 * Always entered and confirmed by the organizer — never fetched or invented.
 */
export interface LbpPerUsdRate {
  num: bigint;
  den: bigint;
}

/** Parse "89000", "89,000" or "89500.25" into an exact rational rate. */
export function parseRate(input: string): LbpPerUsdRate | null {
  const cleaned = input.trim().replace(/[,\s]/g, "");
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(cleaned);
  if (!m) return null;
  const frac = m[2] ?? "";
  const den = 10n ** BigInt(frac.length);
  const num = BigInt(m[1]) * den + BigInt(frac || "0");
  if (num <= 0n) return null;
  return { num, den };
}

export function formatRate(rate: LbpPerUsdRate): string {
  const whole = rate.num / rate.den;
  const rem = rate.num % rate.den;
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  if (rem === 0n) return `1 USD = ${wholeStr} LBP`;
  const digits = rate.den.toString().length - 1;
  return `1 USD = ${wholeStr}.${rem.toString().padStart(digits, "0")} LBP`;
}

export interface Conversion {
  /** Converted amount in the target currency's minor units. */
  amount: bigint;
  /**
   * Exact rounding residue, as a fraction of one target minor unit:
   *   exact = amount + residueNum / residueDen.
   * Recorded on the line so conversion rounding is never hidden.
   */
  residueNum: bigint;
  residueDen: bigint;
}

/**
 * Convert minor units between USD (cents) and LBP (pounds), rounding half
 * away from zero once, and reporting the residue.
 */
export function convert(
  amount: bigint,
  from: Currency,
  to: Currency,
  rate: LbpPerUsdRate,
): Conversion {
  if (from === to) return { amount, residueNum: 0n, residueDen: 1n };
  let n: bigint;
  let d: bigint;
  if (from === "USD" && to === "LBP") {
    // cents × (num/den) / 100
    n = amount * rate.num;
    d = 100n * rate.den;
  } else {
    // pounds × 100 × den / num  → cents
    n = amount * 100n * rate.den;
    d = rate.num;
  }
  const rounded = roundDiv(n, d);
  return { amount: rounded, residueNum: n - rounded * d, residueDen: d };
}
