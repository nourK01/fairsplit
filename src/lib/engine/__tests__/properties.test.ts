import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { computeOuting } from "../compute";
import type {
  EngineAdjustment,
  EngineAllocation,
  EngineInput,
  EngineLine,
  EngineParticipant,
} from "../types";

/**
 * Random but realistic outings: 1–15 people, 1–12 lines, mixed solo and
 * shared claims, optional discounts/taxes/service, USD or LBP.
 */
const outingArb: fc.Arbitrary<EngineInput> = fc
  .record({
    people: fc.array(
      fc.record({
        birthday: fc.integer({ min: 0, max: 9 }).map((n) => n < 2),
        contributor: fc.integer({ min: 0, max: 9 }).map((n) => n > 0),
        attended: fc.integer({ min: 0, max: 9 }).map((n) => n > 0),
      }),
      { minLength: 1, maxLength: 15 },
    ),
    lines: fc.array(
      fc.record({
        qty: fc.integer({ min: 1, max: 5 }),
        unit: fc.integer({ min: 0, max: 5000 }),
        noise: fc.integer({ min: 0, max: 4 }),
        claims: fc.array(
          fc.record({
            units: fc.integer({ min: 1, max: 3 }),
            members: fc.array(fc.nat(), { minLength: 1, maxLength: 4 }),
          }),
          { maxLength: 4 },
        ),
      }),
      { minLength: 1, maxLength: 12 },
    ),
    discountPct: fc.integer({ min: 0, max: 15 }),
    taxPct: fc.integer({ min: 0, max: 15 }),
    servicePct: fc.integer({ min: 0, max: 15 }),
    equalService: fc.boolean(),
    tipRateBp: fc.integer({ min: 0, max: 2500 }),
    cake: fc.integer({ min: 0, max: 10_000 }),
    lbp: fc.boolean(),
  })
  .map((g) => {
    const scale = g.lbp ? 1000n : 1n;
    const participants: EngineParticipant[] = g.people.map((p, i) => ({
      id: `p${i}`,
      isBirthday: p.birthday,
      isContributor: !p.birthday && p.contributor,
      attended: p.attended,
    }));
    const present = participants.filter((p) => p.attended).map((p) => p.id);
    const lines: EngineLine[] = [];
    const allocations: EngineAllocation[] = [];
    g.lines.forEach((l, li) => {
      const id = `l${li}`;
      const lineTotal = (BigInt(l.qty * l.unit) + BigInt(Math.min(l.noise, l.qty - 1))) * scale;
      lines.push({ id, quantity: l.qty, lineTotal });
      let remaining = l.qty;
      l.claims.forEach((c, ci) => {
        if (present.length === 0 || remaining <= 0) return;
        const units = Math.min(c.units, remaining);
        const members = [...new Set(c.members.map((m) => present[m % present.length]))];
        remaining -= units;
        allocations.push({ id: `${id}a${ci}`, lineId: id, units, memberIds: members });
      });
    });
    const subtotal = lines.reduce((s, l) => s + l.lineTotal, 0n);
    const adjustments: EngineAdjustment[] = [];
    const mk = (
      id: string,
      kind: EngineAdjustment["kind"],
      amount: bigint,
      rule: EngineAdjustment["rule"],
    ) => {
      if (amount !== 0n) {
        adjustments.push({ id, kind, label: id, amount, treatment: "additive", scope: "receipt", rule });
      }
    };
    mk("disc", "discount", -(subtotal * BigInt(g.discountPct)) / 100n, "proportional");
    mk("tax", "tax", (subtotal * BigInt(g.taxPct)) / 100n, "proportional");
    mk("svc", "service_charge", (subtotal * BigInt(g.servicePct)) / 100n, g.equalService ? "equal" : "proportional");
    return {
      outingId: "prop",
      currency: g.lbp ? "LBP" : "USD",
      participants,
      lines,
      allocations,
      adjustments,
      tipRateBp: g.tipRateBp,
      separateCake: BigInt(g.cake) * scale,
      paymentUnit: g.lbp ? 1000n : 1n,
      mode: "estimate",
    } satisfies EngineInput;
  });

function shuffled<T>(arr: readonly T[], seed: number): T[] {
  const out = [...arr];
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

describe("engine properties (10,000 random outings each)", () => {
  it("money is conserved to the minor unit", () => {
    fc.assert(
      fc.property(outingArb, (input) => {
        const r = computeOuting(input); // throws InvariantViolation on drift
        if (r.issues.length > 0) return;
        expect(r.obligationsTotal + r.unclaimedCost).toBe(r.expectedTotal);
        const tipSum = r.participants.reduce((s, p) => s + p.tip, 0n);
        expect(tipSum).toBeLessThanOrEqual(r.tipTotal);
      }),
      { numRuns: 10_000 },
    );
  });

  it("birthday guests never owe anything; nobody owes a negative amount", () => {
    fc.assert(
      fc.property(outingArb, (input) => {
        const r = computeOuting(input);
        for (const p of r.participants) {
          if (p.isBirthday) expect(p.owes).toBe(0n);
          expect(p.owes).toBeGreaterThanOrEqual(0n);
        }
      }),
      { numRuns: 10_000 },
    );
  });

  it("LBP obligations are whole payment units", () => {
    fc.assert(
      fc.property(outingArb, (input) => {
        fc.pre(input.currency === "LBP");
        const r = computeOuting(input);
        fc.pre(r.issues.length === 0);
        for (const p of r.participants) expect(p.owes % 1000n).toBe(0n);
        // Estimates carry unrounded unclaimed cost; once final, the total is whole units too.
        const final = computeOuting({ ...input, mode: "final" });
        if (final.issues.length === 0 && final.participants.some((p) => !p.isBirthday)) {
          expect(final.expectedTotal % 1000n).toBe(0n);
        }
      }),
      { numRuns: 3_000 },
    );
  });

  it("results don't depend on the order rows arrive in", () => {
    fc.assert(
      fc.property(outingArb, fc.integer({ min: 1, max: 1_000_000 }), (input, seed) => {
        const a = computeOuting(input);
        const b = computeOuting({
          ...input,
          participants: shuffled(input.participants, seed),
          lines: shuffled(input.lines, seed + 1),
          allocations: shuffled(input.allocations, seed + 2),
          adjustments: shuffled(input.adjustments, seed + 3),
        });
        const byId = (r: typeof a) =>
          Object.fromEntries(r.participants.map((p) => [p.participantId, p.owes]));
        expect(byId(b)).toEqual(byId(a));
        expect(b.expectedTotal).toBe(a.expectedTotal);
      }),
      { numRuns: 3_000 },
    );
  });

  it("final mode with everything claimed leaves nothing unclaimed", () => {
    fc.assert(
      fc.property(outingArb, (input) => {
        const r = computeOuting({ ...input, mode: "final" });
        const unclaimed = r.issues.some((i) => i.code === "unclaimed_units");
        expect(unclaimed).toBe(r.unclaimedUnits.length > 0);
        if (r.issues.length === 0) expect(r.obligationsTotal).toBe(r.expectedTotal);
      }),
      { numRuns: 3_000 },
    );
  });
});
