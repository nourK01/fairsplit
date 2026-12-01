import { abs } from "./money";

/**
 * Deterministic, platform-independent 32-bit FNV-1a hash used only for
 * tie-breaking remainder cents. Not a security primitive.
 */
export function tieBreakHash(context: string, key: string): number {
  const s = `${context}|${key}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export interface WeightedKey {
  key: string;
  weight: bigint;
}

export class ApportionError extends Error {}

/**
 * Split `total` across keys in proportion to their weights, exactly.
 *
 * Largest-remainder method:
 *   q_i = floor(|total| · w_i / W), r_i = (|total| · w_i) mod W
 *   the leftover units go to the largest r_i; ties broken by
 *   tieBreakHash(context, key) ascending, then by key.
 *
 * Guarantees: Σ result === total, every share has the sign of total,
 * and the output depends only on (total, weights, context) — not input order.
 */
export function apportion(
  total: bigint,
  entries: readonly WeightedKey[],
  context: string,
): Map<string, bigint> {
  const result = new Map<string, bigint>();
  const seen = new Set<string>();
  for (const e of entries) {
    if (e.weight < 0n) throw new ApportionError(`negative weight for ${e.key}`);
    if (seen.has(e.key)) throw new ApportionError(`duplicate key ${e.key}`);
    seen.add(e.key);
    result.set(e.key, 0n);
  }
  if (total === 0n) return result;

  const W = entries.reduce((s, e) => s + e.weight, 0n);
  if (W === 0n) {
    throw new ApportionError(
      `cannot apportion ${total} in "${context}": all weights are zero`,
    );
  }

  const t = abs(total);
  const sign = total < 0n ? -1n : 1n;
  const rows = entries.map((e) => {
    const p = t * e.weight;
    return { key: e.key, q: p / W, r: p % W, h: tieBreakHash(context, e.key) };
  });
  let leftover = t - rows.reduce((s, r) => s + r.q, 0n);

  rows.sort((a, b) => {
    if (a.r !== b.r) return a.r > b.r ? -1 : 1;
    if (a.h !== b.h) return a.h - b.h;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
  for (const row of rows) {
    const extra = leftover > 0n && row.r > 0n ? 1n : 0n;
    leftover -= extra;
    result.set(row.key, sign * (row.q + extra));
  }
  if (leftover !== 0n) {
    // Unreachable by construction; guard against silent money loss.
    throw new ApportionError(`internal: leftover ${leftover} in "${context}"`);
  }
  return result;
}

/** Equal split among keys (weights of 1). */
export function splitEqually(
  total: bigint,
  keys: readonly string[],
  context: string,
): Map<string, bigint> {
  return apportion(
    total,
    keys.map((key) => ({ key, weight: 1n })),
    context,
  );
}
