import { describe, expect, it } from "vitest";
import { displayName, guessCategory, itemName, nameKey, parseNameList } from "@/lib/names";
import { bpToPercent, percentToBp } from "@/lib/setup-schemas";
import {
  generateRecoveryCode,
  hashSecret,
  normalizeRecoveryCode,
  pinProblem,
  randomToken,
  sameHash,
  sha256,
  verifySecret,
} from "../crypto";

describe("secret hashing", () => {
  it("verifies the right PIN and rejects others", async () => {
    const stored = await hashSecret("482913");
    expect(stored).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(stored).not.toContain("482913");
    expect(await verifySecret("482913", stored)).toBe(true);
    expect(await verifySecret("482914", stored)).toBe(false);
    expect(await verifySecret("482913", null)).toBe(false);
    expect(await verifySecret("482913", "garbage")).toBe(false);
  });

  it("salts every hash", async () => {
    expect(await hashSecret("482913")).not.toBe(await hashSecret("482913"));
  });

  it("random tokens are long and unique", () => {
    const a = randomToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(a);
    expect(randomToken(16)).toHaveLength(22);
  });

  it("compares hashes safely", () => {
    expect(sameHash(sha256("x"), sha256("x"))).toBe(true);
    expect(sameHash(sha256("x"), sha256("y"))).toBe(false);
    expect(sameHash(sha256("x"), "short")).toBe(false);
  });
});

describe("PIN rules", () => {
  it("requires 6 digits and rejects the most guessable PINs", () => {
    expect(pinProblem("482913")).toBeNull();
    expect(pinProblem("12345")).not.toBeNull();
    expect(pinProblem("12345a")).not.toBeNull();
    expect(pinProblem("000000")).not.toBeNull();
    expect(pinProblem("123456")).not.toBeNull();
    expect(pinProblem("987654")).not.toBeNull();
    expect(pinProblem("135790")).toBeNull();
  });
});

describe("recovery codes", () => {
  it("are readable and normalise however they're typed", () => {
    const code = generateRecoveryCode();
    expect(code).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    expect(normalizeRecoveryCode(code.toLowerCase().replace(/-/g, " "))).toBe(code.replace(/-/g, ""));
  });
});

describe("names", () => {
  it("matches names regardless of case, accents and Arabic spelling variants", () => {
    expect(nameKey("Rámi", "  HADDAD ")).toBe(nameKey("rami", "haddad"));
    expect(nameKey("أحمد")).toBe(nameKey("احمد"));
    expect(nameKey("فاطمة")).toBe(nameKey("فاطمه"));
    expect(nameKey("مُحَمَّد")).toBe(nameKey("محمد"));
    expect(nameKey("Maya", "Khoury")).not.toBe(nameKey("Maya", "Haddad"));
  });

  it("shows nicknames", () => {
    expect(displayName("Maya", "Khoury", "Mimi")).toBe("Maya Khoury (Mimi)");
    expect(displayName(" Maya ", "")).toBe("Maya");
  });

  it("parses pasted lists from chats", () => {
    expect(parseNameList("Maya Khoury\n- Omar Saleh\n3. Lina, Karim  Abi Nader\n\n")).toEqual([
      { first: "Maya", last: "Khoury" },
      { first: "Omar", last: "Saleh" },
      { first: "Lina", last: "" },
      { first: "Karim", last: "Abi Nader" },
    ]);
  });
});

describe("tip percentages", () => {
  it("round-trips basis points", () => {
    expect(percentToBp("10")).toBe(1000);
    expect(percentToBp("12.5")).toBe(1250);
    expect(percentToBp("0")).toBe(0);
    expect(percentToBp("12.345")).toBeNull();
    expect(percentToBp("101")).toBeNull();
    expect(bpToPercent(1000)).toBe("10");
    expect(bpToPercent(1250)).toBe("12.5");
    expect(bpToPercent(1205)).toBe("12.05");
  });
});

describe("receipt item names", () => {
  it("turns scanned capitals into normal words, leaves others alone", () => {
    expect(itemName("SPANISH LATTE REGULA")).toBe("Spanish Latte Regula");
    expect(itemName("Skimmed Milk (1BOX=1")).toBe("Skimmed Milk (1BOX=1");
    expect(itemName("فتوش")).toBe("فتوش");
  });

  it("guesses categories by whole words", () => {
    expect(guessCategory("SPANISH LATTE REGULA")).toBe("drink");
    expect(guessCategory("Americano Regular")).toBe("drink");
    expect(guessCategory("Grilled Steak")).toBe("food"); // not "tea"
    expect(guessCategory("Original Burger")).toBe("food"); // not "gin"
    expect(guessCategory("Shisha Lemon Mint")).toBe("shisha");
    expect(guessCategory("Chocolate Cake")).toBe("dessert");
    expect(guessCategory("عصير برتقال")).toBe("drink");
  });
});
