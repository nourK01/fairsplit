import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { apportion, splitEqually, ApportionError } from "../apportion";
import { convert, formatRate, parseRate } from "../currency";
import { ceilDiv, formatMoney, parseMoney, roundDiv } from "../money";

describe("money", () => {
  it("roundDiv rounds half away from zero", () => {
    expect(roundDiv(5n, 2n)).toBe(3n);
    expect(roundDiv(4n, 3n)).toBe(1n);
    expect(roundDiv(-5n, 2n)).toBe(-3n);
    expect(roundDiv(3003n, 10n)).toBe(300n);
  });

  it("ceilDiv rounds up", () => {
    expect(ceilDiv(6_035_000n, 1000n)).toBe(6035n);
    expect(ceilDiv(6_035_001n, 1000n)).toBe(6036n);
  });

  it("formats USD and LBP", () => {
    expect(formatMoney(3600n, "USD")).toBe("$36.00");
    expect(formatMoney(5n, "USD")).toBe("$0.05");
    expect(formatMoney(3_204_000n, "LBP")).toBe("3,204,000 LBP");
    expect(formatMoney(-234n, "LBP")).toBe("−234 LBP");
  });

  it("parses typed amounts exactly", () => {
    expect(parseMoney("18", "USD")).toBe(1800n);
    expect(parseMoney("18.5", "USD")).toBe(1850n);
    expect(parseMoney("1,350,000", "LBP")).toBe(1_350_000n);
    expect(parseMoney("18.555", "USD")).toBeNull();
    expect(parseMoney("12.5", "LBP")).toBeNull();
    expect(parseMoney("abc", "USD")).toBeNull();
  });
});

describe("apportion", () => {
  it("Example 2: $10.00 shared three ways → 3.34 / 3.33 / 3.33", () => {
    const shares = [...splitEqually(1000n, ["a", "b", "c"], "alloc:x").values()];
    expect(shares.sort()).toEqual([333n, 333n, 334n]);
  });

  it("Example 2: 11% VAT of $8.80 over [23.00, 18.00, 26.50, 12.50]", () => {
    const r = apportion(
      880n,
      [
        { key: "ali", weight: 2300n },
        { key: "maya", weight: 1800n },
        { key: "omar", weight: 2650n },
        { key: "lina", weight: 1250n },
      ],
      "adj:vat",
    );
    expect(r.get("ali")).toBe(253n);
    expect(r.get("maya")).toBe(198n);
    // Omar and Lina tie on remainder .5 — exactly one of them gets the cent.
    expect(r.get("omar")! + r.get("lina")!).toBe(429n);
    expect([291n, 292n]).toContain(r.get("omar"));
    expect([137n, 138n]).toContain(r.get("lina"));
  });

  it("handles negative totals (discounts)", () => {
    const r = splitEqually(-100n, ["a", "b", "c"], "d");
    expect([...r.values()].reduce((s, v) => s + v, 0n)).toBe(-100n);
    for (const v of r.values()) expect(v === -33n || v === -34n).toBe(true);
  });

  it("refuses to drop money when all weights are zero", () => {
    expect(() => apportion(5n, [{ key: "a", weight: 0n }], "x")).toThrow(ApportionError);
    expect(apportion(0n, [{ key: "a", weight: 0n }], "x").get("a")).toBe(0n);
  });

  it("property: exact sum, fair bounds, order independence", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -10_000_000n, max: 10_000_000n }),
        fc.uniqueArray(
          fc.record({
            key: fc.string({ minLength: 1, maxLength: 6 }),
            weight: fc.bigInt({ min: 0n, max: 1_000_000n }),
          }),
          { minLength: 1, maxLength: 15, selector: (e) => e.key },
        ),
        (total, entries) => {
          const W = entries.reduce((s, e) => s + e.weight, 0n);
          fc.pre(W > 0n);
          const r = apportion(total, entries, "ctx");
          const values = [...r.values()];
          expect(values.reduce((s, v) => s + v, 0n)).toBe(total);
          for (const e of entries) {
            const exactFloor = (total < 0n ? -total : total) * e.weight / W;
            const got = r.get(e.key)!;
            const mag = got < 0n ? -got : got;
            expect(mag === exactFloor || mag === exactFloor + 1n).toBe(true);
          }
          const reversed = apportion(total, [...entries].reverse(), "ctx");
          for (const e of entries) expect(reversed.get(e.key)).toBe(r.get(e.key));
        },
      ),
      { numRuns: 2000 },
    );
  });
});

describe("currency at 1 USD = 89,000 LBP", () => {
  const rate = parseRate("89,000")!;

  it("parses and displays the rate with direction", () => {
    expect(rate).toEqual({ num: 89_000n, den: 1n });
    expect(formatRate(rate)).toBe("1 USD = 89,000 LBP");
    expect(parseRate("0")).toBeNull();
    expect(parseRate("-5")).toBeNull();
  });

  it("USD → LBP is exact for a whole-number rate", () => {
    const c = convert(3600n, "USD", "LBP", rate);
    expect(c.amount).toBe(3_204_000n);
    expect(c.residueNum).toBe(0n);
  });

  it("Example 5: LBP lines → USD round half-up to the cent, residue recorded", () => {
    const arguileh = convert(1_350_000n, "LBP", "USD", rate); // 1516.85¢
    expect(arguileh.amount).toBe(1517n);
    expect(arguileh.residueNum).toBeLessThan(0n);
    const cake = convert(2_000_000n, "LBP", "USD", rate); // 2247.19¢
    expect(cake.amount).toBe(2247n);
  });

  it("supports decimal rates exactly", () => {
    const r = parseRate("89500.5")!;
    expect(r).toEqual({ num: 895_005n, den: 10n });
    expect(convert(100n, "USD", "LBP", r).amount).toBe(89_501n); // 89,500.5 → 89,501
  });
});
