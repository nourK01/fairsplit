import { apportion, splitEqually, tieBreakHash, type WeightedKey } from "./apportion";
import { ceilDiv, roundDiv, sum } from "./money";
import {
  CAKE_ID,
  UNCLAIMED_ID,
  type ChargeShare,
  type EngineAdjustment,
  type EngineInput,
  type EngineIssue,
  type EngineResult,
  type ItemPortion,
  type ParticipantResult,
} from "./types";

export const ENGINE_VERSION = "1.0.0";

export class InvariantViolation extends Error {}

type Entity = string; // participant id, CAKE_ID or UNCLAIMED_ID
type Amounts = Map<Entity, bigint>;

function add(map: Amounts, key: Entity, v: bigint) {
  map.set(key, (map.get(key) ?? 0n) + v);
}
function get(map: Amounts, key: Entity): bigint {
  return map.get(key) ?? 0n;
}
function toWeights(map: Amounts, keys: Iterable<Entity>): WeightedKey[] {
  const out: WeightedKey[] = [];
  for (const key of keys) {
    const v = get(map, key);
    out.push({ key, weight: v > 0n ? v : 0n });
  }
  return out;
}

/**
 * Compute every participant's obligation for an outing.
 *
 * Pure and deterministic: same input → same output. All arithmetic is exact
 * BigInt minor units. When `issues` is empty the reconciliation invariant
 *   Σ owes + unclaimedCost === restaurantTotal + tipTotal + cakeTotal + roundingSurplus
 * is asserted (a violation throws InvariantViolation — it indicates a bug).
 */
export function computeOuting(input: EngineInput): EngineResult {
  const issues: EngineIssue[] = [];
  const issue = (code: EngineIssue["code"], message: string, ref?: string) =>
    issues.push({ code, message, ref });

  // ---- 0. Validation -------------------------------------------------------
  if (!Number.isInteger(input.tipRateBp) || input.tipRateBp < 0) {
    issue("invalid_input", "Tip rate must be a non-negative whole number of basis points.");
  }
  if (input.paymentUnit < 1n) issue("invalid_input", "Payment unit must be ≥ 1.");
  if (input.separateCake < 0n) issue("invalid_input", "Cake price cannot be negative.");

  const attended = input.participants.filter((p) => p.attended);
  const participantById = new Map(attended.map((p) => [p.id, p]));
  if (participantById.size !== attended.length) {
    issue("invalid_input", "Duplicate participant ids.");
  }
  const lineById = new Map(input.lines.map((l) => [l.id, l]));
  for (const l of input.lines) {
    if (!Number.isInteger(l.quantity) || l.quantity <= 0) {
      issue("invalid_input", `Line ${l.id} must have a positive whole quantity.`, l.id);
    }
    if (l.lineTotal < 0n) issue("invalid_input", `Line ${l.id} total is negative.`, l.id);
  }
  const hasCakeLine = input.lines.some((l) => l.isCake);
  if (hasCakeLine && input.separateCake > 0n) {
    issue(
      "cake_counted_twice",
      "The cake is on the receipt and also entered separately. Remove one.",
    );
  }

  // Fatal structural problems: return early with zeroed numbers.
  if (issues.some((i) => i.code === "invalid_input")) {
    return emptyResult(input, issues);
  }

  // ---- 1. Validate allocations, group by line ------------------------------
  const allocsByLine = new Map<string, EngineInput["allocations"]>();
  for (const a of input.allocations) {
    const line = lineById.get(a.lineId);
    if (!line) {
      issue("unknown_line", `Allocation ${a.id} refers to an unknown line.`, a.id);
      continue;
    }
    if (line.isCake) {
      issue("allocation_on_cake_line", `The cake line can't be claimed.`, a.id);
      continue;
    }
    if (!Number.isInteger(a.units) || a.units <= 0 || a.memberIds.length === 0) {
      issue("empty_allocation", `Allocation ${a.id} has no units or no members.`, a.id);
      continue;
    }
    if (new Set(a.memberIds).size !== a.memberIds.length) {
      issue("invalid_input", `Allocation ${a.id} lists a member twice.`, a.id);
      continue;
    }
    const unknown = a.memberIds.find((m) => !participantById.has(m));
    if (unknown) {
      issue(
        "unknown_participant",
        `Allocation ${a.id} includes someone who isn't an attending participant.`,
        a.id,
      );
      continue;
    }
    const list = allocsByLine.get(a.lineId) ?? [];
    list.push(a);
    allocsByLine.set(a.lineId, list);
  }

  // ---- 2. Line → buckets → members -----------------------------------------
  const items = new Map<Entity, ItemPortion[]>();
  const gross: Amounts = new Map();
  const lineShares = new Map<string, Amounts>(); // per line: entity → cost
  const unclaimedUnits: { lineId: string; units: number }[] = [];

  const portion = (entity: Entity, lineId: string, p: ItemPortion) => {
    const list = items.get(entity) ?? [];
    list.push(p);
    items.set(entity, list);
    add(gross, entity, p.amount);
    const ls = lineShares.get(lineId) ?? new Map();
    add(ls, entity, p.amount);
    lineShares.set(lineId, ls);
  };

  for (const line of input.lines) {
    if (line.isCake) {
      portion(CAKE_ID, line.id, {
        lineId: line.id,
        allocationId: null,
        units: line.quantity,
        sharedWith: 1,
        amount: line.lineTotal,
      });
      continue;
    }
    let allocs = allocsByLine.get(line.id) ?? [];
    const used = allocs.reduce((s, a) => s + a.units, 0);
    if (used > line.quantity) {
      issue(
        "over_allocated",
        `Line ${line.id}: ${used} units allocated but only ${line.quantity} exist.`,
        line.id,
      );
      allocs = []; // treat the whole line as unclaimed so money stays conserved
    }
    const allocatedUnits = allocs.reduce((s, a) => s + a.units, 0);
    const free = line.quantity - allocatedUnits;
    const buckets: WeightedKey[] = allocs.map((a) => ({
      key: `a:${a.id}`,
      weight: BigInt(a.units),
    }));
    if (free > 0) {
      buckets.push({ key: "u", weight: BigInt(free) });
      unclaimedUnits.push({ lineId: line.id, units: free });
    }
    const bucketCost = apportion(line.lineTotal, buckets, `line:${line.id}`);

    for (const a of allocs) {
      const cost = bucketCost.get(`a:${a.id}`)!;
      const perMember = splitEqually(cost, a.memberIds, `alloc:${a.id}`);
      for (const m of a.memberIds) {
        portion(m, line.id, {
          lineId: line.id,
          allocationId: a.id,
          units: a.units,
          sharedWith: a.memberIds.length,
          amount: perMember.get(m)!,
        });
      }
    }
    if (free > 0) {
      portion(UNCLAIMED_ID, line.id, {
        lineId: line.id,
        allocationId: null,
        units: free,
        sharedWith: 1,
        amount: bucketCost.get("u")!,
      });
    }
  }

  if (input.mode === "final") {
    for (const u of unclaimedUnits) {
      issue("unclaimed_units", `${u.units} unit(s) of line ${u.lineId} are unclaimed.`, u.lineId);
    }
  }

  // Entities that can carry costs, in a stable order.
  const entities: Entity[] = attended.map((p) => p.id);
  if (hasCakeLine) entities.push(CAKE_ID);
  if (unclaimedUnits.length > 0) entities.push(UNCLAIMED_ID);
  const peopleIds = attended.map((p) => p.id);

  // ---- 3. Adjustment allocation helper -------------------------------------
  const allocateAdjustment = (adj: EngineAdjustment, base: Amounts): Amounts => {
    const out: Amounts = new Map();
    if (adj.amount === 0n) return out;

    let scopeBase: Amounts = base;
    let scopeKeys: Entity[] = entities;
    if (adj.scope === "line") {
      const ls = adj.lineId ? lineShares.get(adj.lineId) : undefined;
      if (!ls) {
        issue("unknown_line", `Adjustment "${adj.label}" refers to an unknown line.`, adj.id);
        return out;
      }
      scopeBase = ls;
      scopeKeys = entities.filter((e) => ls.has(e));
    }

    let weights: WeightedKey[];
    if (adj.rule === "manual") {
      const shares = adj.manualShares ?? {};
      const keys = Object.keys(shares);
      const total = sum(Object.values(shares));
      const bad = keys.find((k) => !participantById.has(k));
      if (bad || total !== adj.amount) {
        issue(
          "manual_shares_mismatch",
          `Manual split for "${adj.label}" must name attending people and add up exactly.`,
          adj.id,
        );
        // Fall back to proportional so estimates still reconcile.
        weights = toWeights(scopeBase, scopeKeys);
      } else {
        for (const k of keys) add(out, k, shares[k]);
        return out;
      }
    } else if (adj.rule === "equal") {
      const keys =
        adj.scope === "line"
          ? scopeKeys.filter((e) => e !== CAKE_ID && e !== UNCLAIMED_ID)
          : peopleIds;
      weights = keys.map((key) => ({ key, weight: 1n }));
    } else {
      weights = toWeights(scopeBase, scopeKeys);
    }

    if (weights.reduce((s, w) => s + w.weight, 0n) === 0n) {
      if (peopleIds.length === 0) {
        issue("no_allocation_base", `Nobody to allocate "${adj.label}" to.`, adj.id);
        return out;
      }
      weights = peopleIds.map((key) => ({ key, weight: 1n }));
    }
    for (const [k, v] of apportion(adj.amount, weights, `adj:${adj.id}`)) add(out, k, v);
    return out;
  };

  const additive = input.adjustments.filter((a) => a.treatment === "additive");

  // ---- 4. Discounts (weighted by gross consumption) ------------------------
  const discount: Amounts = new Map();
  for (const adj of additive.filter((a) => a.kind === "discount")) {
    for (const [k, v] of allocateAdjustment(adj, gross)) add(discount, k, v);
  }
  const net: Amounts = new Map();
  for (const e of entities) net.set(e, get(gross, e) + get(discount, e));

  // ---- 5. Taxes, service charges, printed tip, other (weighted by net) -----
  const charges = new Map<Entity, ChargeShare[]>();
  const chargesTotal: Amounts = new Map();
  for (const adj of additive.filter((a) => a.kind !== "discount")) {
    for (const [k, v] of allocateAdjustment(adj, net)) {
      const list = charges.get(k) ?? [];
      list.push({ adjustmentId: adj.id, kind: adj.kind, label: adj.label, amount: v });
      charges.set(k, list);
      add(chargesTotal, k, v);
    }
  }

  // ---- 6. Additional tip on net consumption (cake excluded) ----------------
  const tipKeys = entities.filter((e) => e !== CAKE_ID);
  const tipWeights = toWeights(net, tipKeys);
  const tipBase = tipWeights.reduce((s, w) => s + w.weight, 0n);
  const tipTotal = tipBase === 0n ? 0n : roundDiv(BigInt(input.tipRateBp) * tipBase, 10_000n);
  const tip: Amounts =
    tipTotal === 0n ? new Map() : apportion(tipTotal, tipWeights, "tip");

  // ---- 7. Restaurant cost per entity ---------------------------------------
  const rc: Amounts = new Map();
  for (const e of entities) rc.set(e, get(net, e) + get(chargesTotal, e) + get(tip, e));

  // ---- 8–9. Birthday pool and cake among contributors ----------------------
  const birthdayIds = attended.filter((p) => p.isBirthday).map((p) => p.id);
  const contributorIds = attended
    .filter((p) => !p.isBirthday && p.isContributor)
    .map((p) => p.id);
  const birthdayPool = sum(birthdayIds.map((id) => get(rc, id))) + get(rc, CAKE_ID);
  let poolShare: Amounts = new Map();
  let cakeShare: Amounts = new Map();
  if (contributorIds.length === 0) {
    if (birthdayPool !== 0n || input.separateCake !== 0n) {
      issue(
        "no_contributors",
        "Nobody is set to cover the birthday costs. Mark at least one contributor.",
      );
    }
  } else {
    poolShare = splitEqually(birthdayPool, contributorIds, "birthday-pool");
    cakeShare = splitEqually(input.separateCake, contributorIds, "cake");
  }

  // ---- 10. Pre-rounding obligations ----------------------------------------
  const payers = attended.filter((p) => !p.isBirthday).map((p) => p.id);
  const exact: Amounts = new Map();
  for (const id of payers) {
    exact.set(id, get(rc, id) + get(poolShare, id) + get(cakeShare, id));
  }

  // ---- 11. Payment-unit rounding (sum-preserving, surplus explicit) --------
  const rounding: Amounts = new Map();
  let roundingSurplus = 0n;
  const unit = input.paymentUnit;
  const canRound = unit > 1n && payers.length > 0 && payers.every((id) => get(exact, id) >= 0n);
  if (canRound) {
    const exactTotal = sum(payers.map((id) => get(exact, id)));
    const roundedTotal = ceilDiv(exactTotal, unit) * unit;
    roundingSurplus = roundedTotal - exactTotal;
    const rows = payers.map((id) => {
      const v = get(exact, id);
      return { id, q: v / unit, r: v % unit, h: tieBreakHash("payment-rounding", id) };
    });
    let leftover = roundedTotal / unit - rows.reduce((s, r) => s + r.q, 0n);
    rows.sort((a, b) => (a.r !== b.r ? (a.r > b.r ? -1 : 1) : a.h - b.h || (a.id < b.id ? -1 : 1)));
    for (const row of rows) {
      const extra = leftover > 0n && row.r > 0n ? 1n : 0n;
      leftover -= extra;
      rounding.set(row.id, (row.q + extra) * unit - get(exact, row.id));
    }
  }

  // ---- 12. Assemble ---------------------------------------------------------
  const participants: ParticipantResult[] = attended.map((p) => {
    const owes = p.isBirthday ? 0n : get(exact, p.id) + get(rounding, p.id);
    return {
      participantId: p.id,
      isBirthday: p.isBirthday,
      isContributor: !p.isBirthday && p.isContributor,
      items: items.get(p.id) ?? [],
      grossConsumption: get(gross, p.id),
      discount: get(discount, p.id),
      netConsumption: get(net, p.id),
      charges: charges.get(p.id) ?? [],
      chargesTotal: get(chargesTotal, p.id),
      tip: get(tip, p.id),
      restaurantCost: get(rc, p.id),
      birthdayShare: get(poolShare, p.id),
      cakeShare: get(cakeShare, p.id),
      rounding: get(rounding, p.id),
      owes,
    };
  });

  const restaurantTotal =
    sum(input.lines.map((l) => l.lineTotal)) + sum(additive.map((a) => a.amount));
  const cakeTotal = input.separateCake;
  const expectedTotal = restaurantTotal + tipTotal + cakeTotal + roundingSurplus;
  const obligationsTotal = sum(participants.map((p) => p.owes));
  const unclaimedCost = get(rc, UNCLAIMED_ID);

  const blocking = issues.filter((i) => i.code !== "unclaimed_units");
  if (blocking.length === 0 && obligationsTotal + unclaimedCost !== expectedTotal) {
    throw new InvariantViolation(
      `Reconciliation failed: obligations ${obligationsTotal} + unclaimed ${unclaimedCost} ≠ expected ${expectedTotal}`,
    );
  }

  return {
    currency: input.currency,
    mode: input.mode,
    participants,
    unclaimedCost,
    unclaimedUnits,
    restaurantTotal,
    tipTotal,
    birthdayPool,
    cakeTotal,
    roundingSurplus,
    expectedTotal,
    obligationsTotal,
    issues,
  };
}

function emptyResult(input: EngineInput, issues: EngineIssue[]): EngineResult {
  return {
    currency: input.currency,
    mode: input.mode,
    participants: [],
    unclaimedCost: 0n,
    unclaimedUnits: [],
    restaurantTotal: 0n,
    tipTotal: 0n,
    birthdayPool: 0n,
    cakeTotal: 0n,
    roundingSurplus: 0n,
    expectedTotal: 0n,
    obligationsTotal: 0n,
    issues,
  };
}
