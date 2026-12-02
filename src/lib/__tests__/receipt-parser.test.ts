import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseReceiptText } from "../receipt-parser";

describe("receipt parser", () => {
  it("reads a real Stories Coffee photo (Tesseract OCR, with photo noise)", () => {
    const r = parseReceiptText(readFileSync(`${__dirname}/fixtures-stories-tesseract.txt`, "utf8"));
    expect(r.currency).toBe("LBP");
    expect(r.lines.map((l) => [l.name, l.quantity, l.lineTotal])).toEqual([
      ["SPANISH LATTE REGULA", 1, "550000"],
      ["AMERICANO REGULAR", 1, "350000"],
    ]);
    expect(r.adjustments).toEqual([]); // VAT is in the summary after TOTAL: already included
    expect(r.printedTotal).toBe("900000");
    expect(r.exchangeRate).toBe("89500");
  });

  it("reads the same receipt in OCR.space's table layout", () => {
    const r = parseReceiptText(
      [
        "Stories Coffee", "Zalka", "81 100 462", "VAT # 3812294-601",
        "Slip:\t00000T1002000051627", "Staff:\tMekhayel\tTrans:\t51593", "Date:\t02/12/26 14:36",
        "Description\tAmount",
        "SPANISH LATTE REGULA\t550,000.00\t*", "Espresso House Blend", "1 @ 0.00\t0.00\t*",
        "Skimmed Milk (1BOX=1", "1 @ 0.00\t0.00",
        "AMERICANO REGULAR\t350,000.00\t*", "Espresso House Blend", "1 @ 0.00\t0.00\t*",
        "Total LBP\t900,000.00", "Cash (USD)\t-900,000.00", "USDPOS -10.06 @ 89,463.221",
        "VAT%\tNet.Amt\tVAT\tAmount", "*\t11\t810,810.81\t89,189.19\t900,000.00",
        "Our Exchange Rate is LBP 89,500", "Thinnks Ventures L.L.C. Single Person", "Thank You",
      ].join("\r\n"),
    );
    expect(r.currency).toBe("LBP");
    expect(r.lines.map((l) => [l.name, l.lineTotal])).toEqual([
      ["SPANISH LATTE REGULA", "550000"],
      ["AMERICANO REGULAR", "350000"],
    ]);
    expect(r.printedTotal).toBe("900000");
    expect(r.exchangeRate).toBe("89500");
  });

  it("reads a typical USD receipt (plan Example 1)", () => {
    const r = parseReceiptText(`
      EM SHERIF
      Table 12   Guests 5
      Date: 02/12/2026 21:40
      2 Grilled Chicken   18.00   36.00
      3 x Lemonade        5.00    15.00
      Shisha                      15.00
      Burger                      14.00
      Sub Total                   80.00
      Service 10%                  8.00
      TOTAL                $      88.00
      Thank you!
    `);
    expect(r.currency).toBe("USD");
    expect(r.lines).toEqual([
      { name: "Grilled Chicken", quantity: 2, unitPrice: "18.00", lineTotal: "36.00", flagged: false },
      { name: "Lemonade", quantity: 3, unitPrice: "5.00", lineTotal: "15.00", flagged: false },
      { name: "Shisha", quantity: 1, unitPrice: "15.00", lineTotal: "15.00", flagged: false },
      { name: "Burger", quantity: 1, unitPrice: "14.00", lineTotal: "14.00", flagged: false },
    ]);
    expect(r.adjustments).toEqual([{ kind: "service_charge", label: "Service charge", amount: "8.00" }]);
    expect(r.printedTotal).toBe("88.00");
  });

  it("reads LBP amounts with thousands separators and Arabic text", () => {
    const r = parseReceiptText(`
      مطعم الأرزة
      1 Mezze Platter        1,350,000
      2 Arak   450.000   900.000
      فتوش                     520 000
      TVA 11%                  385,000
      الإجمالي  ل.ل        3,155,000
    `);
    expect(r.currency).toBe("LBP");
    expect(r.lines.map((l) => [l.name, l.quantity, l.lineTotal])).toEqual([
      ["Mezze Platter", 1, "1350000"],
      ["Arak", 2, "900000"],
      ["فتوش", 1, "520000"],
    ]);
    expect(r.adjustments).toEqual([{ kind: "tax", label: "VAT / tax", amount: "385000" }]);
    expect(r.printedTotal).toBe("3155000");
  });

  it("converts Arabic-Indic digits", () => {
    const r = parseReceiptText("١ Shisha  ١٥٫٠٠\nTotal  ١٥٫٠٠ $");
    expect(r.lines[0]).toMatchObject({ name: "Shisha", quantity: 1, lineTotal: "15.00" });
    expect(r.printedTotal).toBe("15.00");
  });

  it("flags lines where quantity × price doesn't match the total", () => {
    const r = parseReceiptText("2 Fries  4.00  9.00\nTotal 9.00 $");
    expect(r.lines[0]).toMatchObject({ quantity: 2, unitPrice: "4.00", lineTotal: "9.00", flagged: true });
  });

  it("reads trailing quantities and discounts", () => {
    const r = parseReceiptText("Lemonade x3  15.00\nRemise  -5.00\nTotal 10.00 USD");
    expect(r.lines[0]).toMatchObject({ name: "Lemonade", quantity: 3, lineTotal: "15.00" });
    expect(r.adjustments).toEqual([{ kind: "discount", label: "Discount", amount: "5.00" }]);
  });

  it("ignores a VAT rate with no amount but reports it as skipped", () => {
    const r = parseReceiptText("Burger 14.00\nVAT 11%\nTotal 14.00 $");
    expect(r.adjustments).toEqual([]);
    expect(r.skipped).toContain("VAT 11%");
  });

  it("reads OCR.space table output exactly as the live API returns it", () => {
    const r = parseReceiptText(
      "EM SHERIF\t\r\n2 Grilled Chicken\t18.00\t36.00\t\r\n3 x Lemonade\t5.00\t15.00\t\r\nShisha\t15.00\t\r\nBurger\t14.00\t\r\nService\t8.00\t\r\nTOTAL\t88.00",
    );
    expect(r.currency).toBe("USD");
    expect(r.lines.map((l) => [l.name, l.quantity, l.unitPrice, l.lineTotal, l.flagged])).toEqual([
      ["Grilled Chicken", 2, "18.00", "36.00", false],
      ["Lemonade", 3, "5.00", "15.00", false],
      ["Shisha", 1, "15.00", "15.00", false],
      ["Burger", 1, "14.00", "14.00", false],
    ]);
    expect(r.adjustments).toEqual([{ kind: "service_charge", label: "Service charge", amount: "8.00" }]);
    expect(r.printedTotal).toBe("88.00");
  });

  it("keeps junk out of items and reports it", () => {
    const r = parseReceiptText("Tel: 01 234 567\nCashier: Rami\nInvoice #4821\nCash 100.00\nChange 12.00\nTotal 88.00 $");
    expect(r.lines).toEqual([]);
    expect(r.printedTotal).toBe("88.00");
    expect(r.skipped.length).toBeGreaterThan(0);
  });
});
