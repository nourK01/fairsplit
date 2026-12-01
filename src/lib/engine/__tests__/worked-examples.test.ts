import { describe, expect, it } from "vitest";
import { computeOuting } from "../compute";
import { convert, parseRate } from "../currency";
import { reconcileReceipt } from "../reconcile";
import { alloc, birthday, charge, line, outing, person } from "./helpers";

const owes = (r: ReturnType<typeof computeOuting>, id: string) =>
  r.participants.find((p) => p.participantId === id)!;

describe("Example 1 — USD, shared shisha, one birthday guest", () => {
  const input = outing({
    participants: [birthday("ali"), person("maya"), person("omar"), person("lina"), person("karim")],
    lines: [
      line("chicken", 2, 3600n),
      line("lemonade", 3, 1500n),
      line("shisha", 1, 1500n),
      line("burger", 1, 1400n),
    ],
    allocations: [
      alloc("c1", "chicken", 1, ["maya"]),
      alloc("c2", "chicken", 1, ["ali"]),
      alloc("l1", "lemonade", 1, ["omar"]),
      alloc("l2", "lemonade", 1, ["lina"]),
      alloc("l3", "lemonade", 1, ["ali"]),
      alloc("s1", "shisha", 1, ["omar", "lina"]),
      alloc("b1", "burger", 1, ["omar"]),
    ],
    adjustments: [charge("service", "service_charge", 800n)],
    separateCake: 3000n,
  });
  const r = computeOuting(input);

  it("has no issues and reconciles to $126.00", () => {
    expect(r.issues).toEqual([]);
    expect(r.restaurantTotal).toBe(8800n);
    expect(r.tipTotal).toBe(800n);
    expect(r.expectedTotal).toBe(12_600n);
    expect(r.obligationsTotal).toBe(12_600n);
  });

  it("matches the plan's table exactly", () => {
    expect(owes(r, "ali").owes).toBe(0n);
    expect(owes(r, "ali").restaurantCost).toBe(2760n);
    expect(r.birthdayPool).toBe(2760n);
    expect(owes(r, "maya").owes).toBe(3600n);
    expect(owes(r, "omar").owes).toBe(4620n);
    expect(owes(r, "lina").owes).toBe(2940n);
    expect(owes(r, "karim").owes).toBe(1440n);
  });

  it("gives Maya the breakdown shown on her bill", () => {
    const m = owes(r, "maya");
    expect(m.netConsumption).toBe(1800n);
    expect(m.chargesTotal).toBe(180n);
    expect(m.tip).toBe(180n);
    expect(m.birthdayShare).toBe(690n);
    expect(m.cakeShare).toBe(750n);
  });

  it("Karim, who ordered nothing, pays only birthday + cake", () => {
    const k = owes(r, "karim");
    expect(k.restaurantCost).toBe(0n);
    expect(k.items).toEqual([]);
    expect(k.owes).toBe(690n + 750n);
  });

  it("shows the shared shisha as a 2-person portion", () => {
    const shisha = owes(r, "lina").items.find((i) => i.lineId === "shisha")!;
    expect(shisha.sharedWith).toBe(2);
    expect(shisha.amount).toBe(750n);
  });
});

describe("Example 3 — two birthday guests, one sharing with a regular guest", () => {
  const r = computeOuting(
    outing({
      participants: [birthday("ali"), birthday("sara"), person("maya"), person("omar"), person("karim")],
      lines: [
        line("platter", 1, 2400n),
        line("steak", 1, 3000n),
        line("juice", 1, 600n),
        line("pasta", 1, 1600n),
      ],
      allocations: [
        alloc("p1", "platter", 1, ["ali", "sara", "maya"]),
        alloc("st", "steak", 1, ["sara"]),
        alloc("j", "juice", 1, ["ali"]),
        alloc("pa", "pasta", 1, ["omar"]),
      ],
      separateCake: 2500n,
    }),
  );

  it("puts only the birthday portions in the pool", () => {
    expect(r.issues).toEqual([]);
    expect(owes(r, "ali").restaurantCost).toBe(1540n);
    expect(owes(r, "sara").restaurantCost).toBe(4180n);
    expect(r.birthdayPool).toBe(5720n);
    expect(owes(r, "maya").restaurantCost).toBe(880n); // her $8 platter share + tip
  });

  it("splits pool and cake with deterministic remainder cents", () => {
    const contributors = ["maya", "omar", "karim"].map((id) => owes(r, id));
    expect(contributors.map((c) => c.birthdayShare).sort()).toEqual([1906n, 1907n, 1907n]);
    expect(contributors.map((c) => c.cakeShare).sort()).toEqual([833n, 833n, 834n]);
    for (const c of contributors) {
      expect(c.owes).toBe(c.restaurantCost + c.birthdayShare + c.cakeShare);
    }
    expect(r.obligationsTotal).toBe(10_860n);
    expect(r.expectedTotal).toBe(10_860n);
  });

  it("is reproducible", () => {
    const again = computeOuting(
      outing({
        participants: [birthday("ali"), birthday("sara"), person("maya"), person("omar"), person("karim")],
        lines: [line("platter", 1, 2400n), line("steak", 1, 3000n), line("juice", 1, 600n), line("pasta", 1, 1600n)],
        allocations: [
          alloc("p1", "platter", 1, ["ali", "sara", "maya"]),
          alloc("st", "steak", 1, ["sara"]),
          alloc("j", "juice", 1, ["ali"]),
          alloc("pa", "pasta", 1, ["omar"]),
        ],
        separateCake: 2500n,
      }),
    );
    expect(again).toEqual(r);
  });
});

describe("Example 4 — LBP only, VAT, rounding to 1,000 LBP", () => {
  const r = computeOuting(
    outing({
      currency: "LBP",
      paymentUnit: 1000n,
      participants: [birthday("nadine"), person("rami"), person("joe"), person("tala")],
      lines: [
        line("mezze", 1, 1_350_000n),
        line("arak", 3, 1_350_000n),
        line("lemonade", 1, 280_000n),
        line("fattoush", 1, 520_000n),
      ],
      allocations: [
        alloc("m", "mezze", 1, ["nadine", "rami", "joe", "tala"]),
        alloc("a1", "arak", 2, ["rami"]),
        alloc("a2", "arak", 1, ["joe"]),
        alloc("l", "lemonade", 1, ["tala"]),
        alloc("f", "fattoush", 1, ["nadine"]),
      ],
      adjustments: [charge("vat", "tax", 385_000n)],
      separateCake: 1_800_000n,
    }),
  );

  it("computes VAT, tip and restaurant cost exactly", () => {
    expect(r.issues).toEqual([]);
    expect(r.tipTotal).toBe(350_000n);
    expect(owes(r, "nadine").restaurantCost).toBe(1_037_575n);
    expect(owes(r, "rami").restaurantCost).toBe(1_497_375n);
    expect(owes(r, "joe").restaurantCost).toBe(952_875n);
    expect(owes(r, "tala").restaurantCost).toBe(747_175n);
  });

  it("rounds to the payment unit without changing the total", () => {
    expect(r.roundingSurplus).toBe(0n);
    expect(owes(r, "rami").owes).toBe(2_443_000n);
    expect(owes(r, "joe").owes).toBe(1_899_000n);
    expect(owes(r, "tala").owes).toBe(1_693_000n);
    expect(r.obligationsTotal).toBe(6_035_000n);
    expect(r.expectedTotal).toBe(6_035_000n);
    const roundingSum = r.participants.reduce((s, p) => s + p.rounding, 0n);
    expect(roundingSum).toBe(0n);
  });

  it("rounds the total up and shows the surplus when it doesn't divide evenly", () => {
    const r2 = computeOuting(
      outing({
        currency: "LBP",
        paymentUnit: 1000n,
        tipRateBp: 0,
        participants: [person("a"), person("b"), person("c")],
        lines: [line("x", 1, 100_000n)],
        allocations: [alloc("x1", "x", 1, ["a", "b", "c"])],
      }),
    );
    // 100,000 / 3 = 33,333.33 → total already a multiple of 1,000: 34k + 33k + 33k
    expect(r2.roundingSurplus).toBe(0n);
    expect(r2.participants.map((p) => p.owes).sort()).toEqual([33_000n, 33_000n, 34_000n]);

    const r3 = computeOuting(
      outing({
        currency: "LBP",
        paymentUnit: 1000n,
        tipRateBp: 0,
        participants: [person("a"), person("b")],
        lines: [line("x", 1, 100_500n)],
        allocations: [alloc("x1", "x", 1, ["a", "b"])],
      }),
    );
    expect(r3.roundingSurplus).toBe(500n);
    expect(r3.expectedTotal).toBe(101_000n);
    expect(r3.obligationsTotal).toBe(101_000n);
    for (const p of r3.participants) expect(p.owes % 1000n).toBe(0n);
  });
});

describe("Example 5 — mixed currency at 1 USD = 89,000 LBP", () => {
  const rate = parseRate("89000")!;
  const arguilehUsd = convert(1_350_000n, "LBP", "USD", rate).amount; // $15.17
  const cakeUsd = convert(2_000_000n, "LBP", "USD", rate).amount; // $22.47
  const lines = [line("mains", 2, 6000n), line("arguileh", 1, arguilehUsd)];

  it("reconciles against the printed USD total", () => {
    expect(reconcileReceipt(lines, [], 7517n, 5n).status).toBe("match");
    const off = reconcileReceipt(lines, [], 7518n, 5n);
    expect(off.status).toBe("small_difference");
    expect(off.difference).toBe(-1n);
  });

  it("an accepted 1¢ difference becomes a visible adjustment and still reconciles", () => {
    const r = computeOuting(
      outing({
        participants: [birthday("ali"), person("maya"), person("omar")],
        lines,
        allocations: [
          alloc("m1", "mains", 1, ["ali"]),
          alloc("m2", "mains", 1, ["maya"]),
          alloc("ar", "arguileh", 1, ["maya", "omar"]),
        ],
        adjustments: [charge("fx", "other", 1n, "proportional", { label: "Conversion rounding" })],
        separateCake: cakeUsd,
      }),
    );
    expect(r.issues).toEqual([]);
    expect(r.restaurantTotal).toBe(7518n);
    expect(r.obligationsTotal).toBe(r.expectedTotal);
    expect(owes(r, "ali").owes).toBe(0n);
  });
});

describe("guard rails", () => {
  it("refuses to charge the cake twice", () => {
    const r = computeOuting(
      outing({
        participants: [birthday("ali"), person("maya")],
        lines: [line("cake", 1, 3000n, true)],
        separateCake: 3000n,
      }),
    );
    expect(r.issues.map((i) => i.code)).toContain("cake_counted_twice");
  });

  it("a cake line is split among contributors, untipped", () => {
    const r = computeOuting(
      outing({
        participants: [birthday("ali"), person("maya"), person("omar")],
        lines: [line("cake", 1, 3000n, true), line("tea", 2, 1000n)],
        allocations: [alloc("t", "tea", 2, ["maya", "omar"])],
      }),
    );
    expect(r.issues).toEqual([]);
    expect(r.tipTotal).toBe(100n); // 10% of tea only
    expect(r.birthdayPool).toBe(3000n);
    expect(owes(r, "maya").owes).toBe(500n + 50n + 1500n);
  });

  it("blocks finalization with unclaimed units but still estimates", () => {
    const base = {
      participants: [person("maya")],
      lines: [line("lemonade", 3, 1500n)],
      allocations: [alloc("l", "lemonade", 1, ["maya"])],
    };
    const final = computeOuting(outing({ ...base, mode: "final" }));
    expect(final.issues.map((i) => i.code)).toEqual(["unclaimed_units"]);

    const est = computeOuting(outing({ ...base, mode: "estimate" }));
    expect(est.issues).toEqual([]);
    expect(est.unclaimedUnits).toEqual([{ lineId: "lemonade", units: 2 }]);
    expect(owes(est, "maya").owes).toBe(550n);
    expect(est.unclaimedCost).toBe(1100n);
    expect(est.obligationsTotal + est.unclaimedCost).toBe(est.expectedTotal);
  });

  it("reports when nobody can cover the birthday costs", () => {
    const r = computeOuting(
      outing({
        participants: [birthday("ali")],
        lines: [line("x", 1, 1000n)],
        allocations: [alloc("a", "x", 1, ["ali"])],
      }),
    );
    expect(r.issues.map((i) => i.code)).toContain("no_contributors");
  });

  it("excludes people marked as not attending", () => {
    const r = computeOuting(
      outing({
        participants: [birthday("ali"), person("maya"), person("ghost", { attended: false })],
        lines: [line("x", 1, 1000n)],
        allocations: [alloc("a", "x", 1, ["ali"])],
        separateCake: 1000n,
      }),
    );
    expect(r.participants.map((p) => p.participantId)).toEqual(["ali", "maya"]);
    expect(owes(r, "maya").owes).toBe(1100n + 1000n);
  });

  it("a non-contributor pays their own food but no birthday or cake share", () => {
    const r = computeOuting(
      outing({
        participants: [birthday("ali"), person("maya"), person("kid", { isContributor: false })],
        lines: [line("x", 2, 2000n)],
        allocations: [alloc("a", "x", 1, ["ali"]), alloc("b", "x", 1, ["kid"])],
        separateCake: 1000n,
      }),
    );
    expect(owes(r, "kid").owes).toBe(1100n);
    expect(owes(r, "maya").owes).toBe(1100n + 1000n);
  });

  it("applies discounts before tip and proportional charges", () => {
    const r = computeOuting(
      outing({
        participants: [person("a"), person("b")],
        lines: [line("x", 1, 3000n), line("y", 1, 1000n)],
        allocations: [alloc("1", "x", 1, ["a"]), alloc("2", "y", 1, ["b"])],
        adjustments: [charge("d", "discount", -400n), charge("svc", "service_charge", 360n)],
      }),
    );
    expect(owes(r, "a").netConsumption).toBe(2700n);
    expect(owes(r, "b").netConsumption).toBe(900n);
    expect(r.tipTotal).toBe(360n);
    expect(owes(r, "a").owes).toBe(2700n + 270n + 270n);
    expect(r.obligationsTotal).toBe(r.expectedTotal);
  });

  it("validates manual shares", () => {
    const r = computeOuting(
      outing({
        participants: [person("a"), person("b")],
        lines: [line("x", 1, 1000n)],
        allocations: [alloc("1", "x", 1, ["a", "b"])],
        adjustments: [charge("m", "other", 300n, "manual", { manualShares: { a: 100n, b: 100n } })],
      }),
    );
    expect(r.issues.map((i) => i.code)).toContain("manual_shares_mismatch");
  });
});
