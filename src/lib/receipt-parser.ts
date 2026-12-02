/**
 * Turns OCR text from a restaurant receipt into editable draft rows.
 * Deterministic and conservative: anything uncertain is flagged for review,
 * and nothing is ever saved without the organizer confirming it.
 * Handles English/French/Arabic keywords, Arabic-Indic digits, USD and LBP.
 */
import type { Currency } from "./engine/money";

export interface ParsedLine {
  name: string;
  quantity: number;
  unitPrice: string; // decimal string, "" when not printed
  lineTotal: string; // decimal string
  /** Needs a human look: qty × price ≠ total, missing qty, odd text. */
  flagged: boolean;
}

export interface ParsedAdjustment {
  kind: "tax" | "service_charge" | "discount" | "printed_tip";
  label: string;
  amount: string; // positive decimal string
}

export interface ParsedReceipt {
  currency: Currency;
  lines: ParsedLine[];
  adjustments: ParsedAdjustment[];
  printedTotal: string;
  /** Lines we couldn't use — shown so nothing silently disappears. */
  skipped: string[];
}

/** Arabic-Indic (٠-٩) and Persian (۰-۹) digits → 0-9; Arabic decimal/thousands marks → . and , */
function normalizeDigits(s: string): string {
  return s
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, ".")
    .replace(/٬/g, ",");
}

const KW = {
  total: /\b(grand\s*total|total\s*(due|ttc)?|net\s*(total|amount)?|amount\s*due|à\s*payer|a\s*payer|to\s*pay)\b|الإجمالي|الاجمالي|المجموع\s*الكلي|المبلغ\s*المستحق/i,
  subtotal: /\b(sub\s*-?\s*total|sous[\s-]*total|total\s*ht)\b|المجموع\s*الفرعي/i,
  tax: /\b(vat|tva|tax|taxe)\b|ضريبة|القيمة\s*المضافة/i,
  service: /\b(service(\s*charge)?|serv\.?)\b|خدمة/i,
  discount: /\b(discount|remise|promo|réduction|reduction)\b|خصم|حسم/i,
  tip: /\b(tip|pourboire|gratuity)\b|بقشيش|إكرامية/i,
  skip: /\b(table|tel|phone|date|time|cashier|server|waiter|invoice|receipt|bill\s*no|check\s*no|order|guests?|cover|thank|merci|www\.|@|change|cash|card|visa|master|paid|tendered|rate)\b|^\s*#|طاولة|هاتف|تاريخ|شكرا/i,
  lbp: /\b(lbp|l\.?\s?l\.?|ll)\b|ل\.?\s?ل|ليرة/i,
  usd: /\$|\busd\b|دولار/i,
};

// Amount tokens: 1,350,000 | 1.350.000 | 1 350 000 | 18.50 | 18,50 | 15
const AMOUNT = /(?<![\w.,])(\d{1,3}(?:[ ,.](?=\d{3}(?!\d))\d{3})+|\d+)(?:[.,](\d{1,2}))?(?![\d])/g;

interface Amount {
  value: number; // in major units, exact enough for 2 decimals
  text: string;
  index: number;
  hasDecimals: boolean;
}

function amountsIn(line: string): Amount[] {
  const out: Amount[] = [];
  for (const m of line.matchAll(AMOUNT)) {
    const intPart = m[1].replace(/[ ,.]/g, "");
    const dec = m[2] ?? "";
    if (intPart.length > 12) continue;
    out.push({
      value: Number(intPart) + (dec ? Number(dec) / 10 ** dec.length : 0),
      text: m[0],
      index: m.index ?? 0,
      hasDecimals: dec.length > 0,
    });
  }
  return out;
}

function fmt(v: number, currency: Currency): string {
  return currency === "LBP" ? String(Math.round(v)) : (Math.round(v * 100) / 100).toFixed(2);
}

function cleanName(s: string): string {
  return s
    .replace(AMOUNT, " ")
    .replace(/(\$|usd|lbp|l\.l\.?|ل\.?ل)/gi, " ")
    .replace(/[|:*_=~]+/g, " ")
    .replace(/\s+[xX×]\s*$/, "")
    .replace(/^\s*[xX×]\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function detectCurrency(text: string, amounts: number[]): Currency {
  const lbp = KW.lbp.test(text);
  const usd = KW.usd.test(text);
  if (lbp && !usd) return "LBP";
  if (usd && !lbp) return "USD";
  // Lebanese pound prices are in the thousands; dollar prices rarely are.
  const big = amounts.filter((a) => a >= 10000).length;
  return big >= Math.max(1, amounts.length / 2) ? "LBP" : "USD";
}

export function parseReceiptText(raw: string): ParsedReceipt {
  const textLines = normalizeDigits(raw)
    .split(/\r?\n/)
    .map((l) => l.replace(/\t+/g, "  ").trim())
    .filter((l) => l.length > 0);

  const allAmounts = textLines.flatMap((l) => amountsIn(l).map((a) => a.value));
  const currency = detectCurrency(raw, allAmounts);

  const lines: ParsedLine[] = [];
  const adjustments: ParsedAdjustment[] = [];
  const skipped: string[] = [];
  let printedTotal = "";

  for (const line of textLines) {
    const amounts = amountsIn(line);
    const letters = /[A-Za-z؀-ۿ]/.test(line);
    const last = amounts[amounts.length - 1];

    if (KW.subtotal.test(line)) continue; // recomputed from items
    if (KW.total.test(line) && last) {
      printedTotal = fmt(last.value, currency); // the last "total" line wins
      continue;
    }
    if (last && KW.discount.test(line)) {
      adjustments.push({ kind: "discount", label: "Discount", amount: fmt(last.value, currency) });
      continue;
    }
    if (last && KW.service.test(line)) {
      adjustments.push({ kind: "service_charge", label: "Service charge", amount: fmt(last.value, currency) });
      continue;
    }
    if (last && KW.tax.test(line)) {
      // "VAT 11%" with a single number is a rate, not an amount.
      const amt = amounts.length > 1 || !/%/.test(line) ? last : null;
      if (amt) adjustments.push({ kind: "tax", label: "VAT / tax", amount: fmt(amt.value, currency) });
      else skipped.push(line);
      continue;
    }
    if (last && KW.tip.test(line)) {
      adjustments.push({ kind: "printed_tip", label: "Tip already on the receipt", amount: fmt(last.value, currency) });
      continue;
    }
    if (!last || !letters || KW.skip.test(line)) {
      if (line.length > 2) skipped.push(line);
      continue;
    }

    // ---- an item line
    let rest = line;
    let quantity = 1;
    let qtyFound = false;
    // "2 Lemonade …" / "2x Lemonade …": a small leading number followed by a word.
    const lead = /^\s*(\d{1,2})\s*[xX×]?\s+(?=[A-Za-z؀-ۿ])/.exec(rest);
    // "Lemonade x2 …" / "Lemonade 2x …"
    const trail = /(?:[xX×]\s*(\d{1,2})|(\d{1,2})\s*[xX×])(?=\s|$)/.exec(rest);
    if (lead) {
      quantity = Number(lead[1]);
      qtyFound = true;
      rest = rest.slice(lead[0].length);
    } else if (trail) {
      quantity = Number(trail[1] ?? trail[2]);
      qtyFound = true;
      rest = rest.replace(trail[0], " ");
    }
    if (quantity < 1) quantity = 1;

    const prices = amountsIn(rest);
    const total = prices[prices.length - 1];
    if (!total) {
      skipped.push(line);
      continue;
    }
    const unit = prices.length >= 2 ? prices[prices.length - 2] : null;
    const name = cleanName(rest.slice(0, prices[0].index));
    if (!name) {
      skipped.push(line);
      continue;
    }
    const consistent = unit ? Math.abs(unit.value * quantity - total.value) < 0.005 : true;
    lines.push({
      name,
      quantity,
      unitPrice: unit ? fmt(unit.value, currency) : quantity === 1 ? fmt(total.value, currency) : "",
      lineTotal: fmt(total.value, currency),
      flagged: !consistent || (!qtyFound && /\d/.test(name)) || name.length < 2,
    });
  }

  return { currency, lines, adjustments, printedTotal, skipped };
}
