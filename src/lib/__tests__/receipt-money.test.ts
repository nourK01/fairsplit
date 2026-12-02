import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseRate } from "../engine/currency";
import { receiptToUsd } from "../receipt-money";

const rate = parseRate("89500")!;

describe("receipt → USD", () => {
  it("your Stories Coffee receipt: 900,000 LBP → $10.06, lines add up exactly", () => {
    const r = receiptToUsd(
      {
        receiptCurrency: "LBP",
        lines: [
          { currency: "LBP", total: 550_000n },
          { currency: "LBP", total: 350_000n },
        ],
        adjustments: [],
        printedTotal: 900_000n,
      },
      rate,
    );
    expect(r.difference).toBe(0n);
    expect(r.linesUsd).toEqual([615n, 391n]); // $6.15 + $3.91
    expect(r.printedUsd).toBe(1006n); // $10.06
  });

  it("keeps USD receipts exact", () => {
    const r = receiptToUsd(
      { receiptCurrency: "USD", lines: [{ currency: "USD", total: 3600n }], adjustments: [800n], printedTotal: 4400n },
      null,
    );
    expect(r).toMatchObject({ linesUsd: [3600n], adjustmentsUsd: [800n], printedUsd: 4400n, difference: 0n });
  });

  it("reports a mismatch in the receipt's own currency", () => {
    const r = receiptToUsd(
      { receiptCurrency: "LBP", lines: [{ currency: "LBP", total: 550_000n }], adjustments: [], printedTotal: 560_000n },
      rate,
    );
    expect(r.difference).toBe(10_000n);
  });

  it("requires a rate whenever LBP is involved", () => {
    expect(() =>
      receiptToUsd({ receiptCurrency: "LBP", lines: [{ currency: "LBP", total: 1n }], adjustments: [], printedTotal: null }, null),
    ).toThrow("rate_required");
  });

  it("property: an LBP receipt that adds up in LBP adds up to the cent in USD", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 5_000_000 }), { minLength: 1, maxLength: 15 }),
        fc.array(fc.integer({ min: -500_000, max: 500_000 }), { maxLength: 3 }),
        fc.integer({ min: 15_000, max: 120_000 }),
        (lines, adjs, r) => {
          const lbpLines = lines.map((v) => ({ currency: "LBP" as const, total: BigInt(v) }));
          const adjustments = adjs.map(BigInt);
          const printed = lbpLines.reduce((s, l) => s + l.total, 0n) + adjustments.reduce((s, a) => s + a, 0n);
          const res = receiptToUsd({ receiptCurrency: "LBP", lines: lbpLines, adjustments, printedTotal: printed }, parseRate(String(r))!);
          const sum = res.linesUsd.reduce((s, v) => s + v, 0n) + res.adjustmentsUsd.reduce((s, v) => s + v, 0n);
          expect(res.difference).toBe(0n);
          expect(sum).toBe(res.printedUsd);
          for (const v of res.linesUsd) expect(v).toBeGreaterThanOrEqual(0n);
        },
      ),
      { numRuns: 2000 },
    );
  });
});
