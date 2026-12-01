/**
 * Exact money primitives. All authoritative amounts are BigInt minor units:
 *   USD → cents (scale 2), LBP → whole pounds (scale 0).
 * Never use JS `number` arithmetic on money.
 */

export type Currency = "USD" | "LBP";

export const CURRENCY_SCALE: Record<Currency, number> = {
  USD: 2,
  LBP: 0,
};

/** Default smallest *payment* unit, in minor units. */
export const DEFAULT_PAYMENT_UNIT: Record<Currency, bigint> = {
  USD: 1n,
  LBP: 1000n,
};

export function abs(n: bigint): bigint {
  return n < 0n ? -n : n;
}

/**
 * Divide n by d (d > 0) rounding half away from zero.
 * e.g. roundDiv(5n, 2n) = 3n, roundDiv(-5n, 2n) = -3n.
 */
export function roundDiv(n: bigint, d: bigint): bigint {
  if (d <= 0n) throw new RangeError("roundDiv: divisor must be positive");
  if (n < 0n) return -roundDiv(-n, d);
  return (2n * n + d) / (2n * d);
}

/** Integer division rounding toward +infinity (d > 0). */
export function ceilDiv(n: bigint, d: bigint): bigint {
  if (d <= 0n) throw new RangeError("ceilDiv: divisor must be positive");
  const q = n / d;
  return n % d === 0n || n < 0n ? q : q + 1n;
}

export function sum(values: Iterable<bigint>): bigint {
  let s = 0n;
  for (const v of values) s += v;
  return s;
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Human formatting: USD → "$36.00", LBP → "3,204,000 LBP". */
export function formatMoney(minor: bigint, currency: Currency): string {
  const neg = minor < 0n;
  const a = abs(minor);
  const scale = CURRENCY_SCALE[currency];
  let body: string;
  if (scale === 0) {
    body = groupThousands(a.toString());
  } else {
    const factor = 10n ** BigInt(scale);
    const whole = groupThousands((a / factor).toString());
    const frac = (a % factor).toString().padStart(scale, "0");
    body = `${whole}.${frac}`;
  }
  const sign = neg ? "−" : "";
  return currency === "USD" ? `${sign}$${body}` : `${sign}${body} LBP`;
}

/** Plain decimal for an input field: USD 1850n → "18.50", LBP 1350000n → "1350000". */
export function toDecimalString(minor: bigint, currency: Currency): string {
  const scale = CURRENCY_SCALE[currency];
  const neg = minor < 0n;
  const a = abs(minor);
  if (scale === 0) return `${neg ? "-" : ""}${a}`;
  const factor = 10n ** BigInt(scale);
  return `${neg ? "-" : ""}${a / factor}.${(a % factor).toString().padStart(scale, "0")}`;
}

/**
 * Parse a user-typed decimal amount ("18", "18.5", "1,350,000") into minor units.
 * Rejects more decimals than the currency allows. Returns null on invalid input.
 */
export function parseMoney(input: string, currency: Currency): bigint | null {
  const cleaned = input.trim().replace(/[,\s]/g, "");
  const m = /^(-)?(\d+)(?:\.(\d+))?$/.exec(cleaned);
  if (!m) return null;
  const scale = CURRENCY_SCALE[currency];
  const frac = m[3] ?? "";
  if (frac.length > scale) return null;
  const minor =
    BigInt(m[2]) * 10n ** BigInt(scale) + BigInt(frac.padEnd(scale, "0") || "0");
  return m[1] ? -minor : minor;
}
