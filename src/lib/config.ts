/**
 * App-wide defaults. Every value here is a *suggestion* the organizer confirms
 * or changes per outing — none is applied silently.
 */

/** Pre-filled in the rate field; the organizer must confirm it for each outing. */
export const SUGGESTED_LBP_PER_USD = "89000";

/** Additional tip, in basis points (1000 = 10%). */
export const DEFAULT_TIP_RATE_BP = 1000;

/** Pending shared allocations expire after this long without answers. */
export const PENDING_SHARE_TTL_MS = 24 * 60 * 60 * 1000;

/** Units of a declined share stay reserved this long so the initiator can fix it. */
export const REJECTED_SHARE_HOLD_MS = 15 * 60 * 1000;
