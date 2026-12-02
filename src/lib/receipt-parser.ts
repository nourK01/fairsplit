/**
 * Turns OCR text from a restaurant receipt into editable draft rows.
 *
 * Reads a receipt the way a person does:
 *  - items sit between the header and the first TOTAL line; everything after
 *    TOTAL (payments, change, VAT summary tables, barcodes) is ignored —
 *    except the shop's printed exchange rate;
 *  - a price is a standalone number token ("550,000.00", "$18.00"), never a
 *    number glued to letters ("1BOX=1");
 *  - zero-priced modifier lines ("1 @ 0.00") and header lines (slip, staff,
 *    VAT #, date…) are not items; noisy text from photos is filtered out.
 * Conservative by design: uncertain rows are flagged, and nothing is saved
 * until the organizer confirms the receipt.
 */
import type { Currency } from "./engine/money";

export interface ParsedLine {
  name: string;
  quantity: number;
  unitPrice: string; // decimal string, "" when not printed
  lineTotal: string; // decimal string
  /** Needs a human look: qty × price ≠ total, odd text. */
  flagged: boolean;
}

export interface ParsedAdjustment {
  kind: "tax" | "service_charge" | "discount" | "printed_tip";
  label: string;
  amount: string; // positive decimal string
}

export interface ParsedReceipt {
  /** Currency the receipt total is printed in. */
  currency: Currency;
  lines: ParsedLine[];
  adjustments: ParsedAdjustment[];
  printedTotal: string;
  /** "LBP per 1 USD" if the receipt prints its exchange rate, else "". */
  exchangeRate: string;
  /** Lines we couldn't use — so nothing silently disappears. */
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
  total: /\b(grand\s*total|total|net\s*(total|amount)|amount\s*due|à\s*payer|a\s*payer|to\s*pay)\b|الإجمالي|الاجمالي|المجموع\s*الكلي|المبلغ\s*المستحق/i,
  subtotal: /\b(sub\s*-?\s*total|sous[\s-]*total|total\s*ht)\b|المجموع\s*الفرعي/i,
  tax: /\b(vat|tva|tax|taxe)\b|ضريبة|القيمة\s*المضافة/i,
  service: /\b(service(\s*charge)?|serv\.?)\b|خدمة/i,
  discount: /\b(discount|remise|promo|réduction|reduction)\b|خصم|حسم/i,
  tip: /\b(tip|pourboire|gratuity)\b|بقشيش|إكرامية/i,
  header: /\b(description|item|qty|quantity|amount|price|article|désignation)\b/i,
  skip: /\b(table|tel|phone|mob|date|time|cashier|server|waiter|staff|slip|trans|invoice|receipt|bill\s*no|check\s*no|order|guests?|cover|thank|merci|change|cash|card|visa|master|paid|tendered|rate|pos|usdpos|ref|terminal|auth)\b|#|www\.|@\s*[1-9]|طاولة|هاتف|تاريخ|شكرا/i,
  lbp: /\b(lbp|l\.?\s?l\.?|ll)\b|ل\.?\s?ل|ليرة/i,
  usd: /\$|\busd\b|دولار/i,
  exchangeRate: /exchange\s*rate[^0-9]{0,20}(\d{1,3}(?:[,. ]\d{3})+|\d{4,6})/i,
};

const LETTERS = /[A-Za-z؀-ۿ]/;
const WORD = /[A-Za-z؀-ۿ]{3,}/;

interface Tok {
  text: string;
  amount: number | null; // major units when the token is a standalone number
  decimals: boolean;
}

/** A standalone money token: optional sign/currency marks around a number. */
function asAmount(raw: string): { value: number; decimals: boolean } | null {
  if (/%/.test(raw)) return null; // "11%" is a rate, not a price
  const t = raw.replace(/^[($€£+]+|[)*:;,.]+$/g, "").replace(/^\$|\$$/g, "");
  const neg = t.startsWith("-");
  const body = neg ? t.slice(1).replace(/^\$/, "") : t;
  // 1,350,000 | 1.350.000 | 18.50 | 18,50 | 15 | 550,000.00
  const m = /^(\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,](\d{1,2}))?$/.exec(body);
  if (!m) return null;
  const int = Number(m[1].replace(/[.,]/g, ""));
  const dec = m[2] ? Number(m[2]) / 10 ** m[2].length : 0;
  return { value: (neg ? -1 : 1) * (int + dec), decimals: Boolean(m[2]) };
}

function tokenize(line: string): Tok[] {
  const raw = line.split(/\s+/).filter(Boolean);
  const out: Tok[] = [];
  for (let i = 0; i < raw.length; i++) {
    let text = raw[i];
    // "520 000" / "1 350 000": glue space-separated thousands groups
    while (/^\d{1,3}$/.test(text.replace(/^[-$]/, "")) && /^\d{3}([.,]\d{1,2})?\*?$/.test(raw[i + 1] ?? "")) {
      text += raw[++i];
    }
    const a = asAmount(text);
    out.push({ text, amount: a ? a.value : null, decimals: a?.decimals ?? false });
  }
  return out;
}

function fmt(v: number, currency: Currency): string {
  return currency === "LBP" ? String(Math.round(Math.abs(v))) : (Math.round(Math.abs(v) * 100) / 100).toFixed(2);
}

/** Looks like real words rather than photo noise. */
function plausibleName(name: string): boolean {
  if (!WORD.test(name)) return false;
  const chars = name.replace(/\s/g, "");
  const letters = (chars.match(/[A-Za-z؀-ۿ]/g) ?? []).length;
  return letters / Math.max(chars.length, 1) >= 0.6;
}

function cleanName(words: string[]): string {
  return words
    .join(" ")
    .replace(/[|*_=~©®»«•]+/g, " ")
    .replace(/(^|\s)[xX×](\s|$)/g, " ")
    .replace(/\b(usd|lbp)\b/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/^[^A-Za-z؀-ۿ0-9]+|[^A-Za-z؀-ۿ0-9)]+$/g, "")
    .trim();
}

export function parseReceiptText(raw: string): ParsedReceipt {
  const textLines = normalizeDigits(raw)
    .split(/\r?\n/)
    .map((l) => l.replace(/\t+/g, "  ").trim())
    .filter((l) => l.length > 0);

  // ---- exchange rate printed anywhere ("Our Exchange Rate is LBP 89,500")
  let exchangeRate = "";
  for (const l of textLines) {
    const m = KW.exchangeRate.exec(l);
    if (m) {
      const v = Number(m[1].replace(/[,. ]/g, ""));
      if (v >= 1000 && v <= 1_000_000) exchangeRate = String(v);
    }
  }

  // ---- zone: after the column header (if any), up to the first TOTAL line
  const headerIdx = textLines.findIndex((l) => KW.header.test(l) && tokenize(l).every((t) => t.amount === null));
  const start = headerIdx >= 0 ? headerIdx + 1 : 0;
  let totalIdx = -1;
  for (let i = start; i < textLines.length; i++) {
    const l = textLines[i];
    if (KW.total.test(l) && !KW.subtotal.test(l) && tokenize(l).some((t) => t.amount !== null)) {
      totalIdx = i;
      break;
    }
  }
  const end = totalIdx >= 0 ? totalIdx : textLines.length;

  // ---- currency: the TOTAL line's marker wins; then the item zone; then magnitude
  const zoneText = textLines.slice(start, end + 1).join("\n");
  const totalLine = totalIdx >= 0 ? textLines[totalIdx] : "";
  const zoneAmounts = textLines.slice(start, end + 1).flatMap((l) => tokenize(l).map((t) => t.amount ?? 0)).filter((v) => v > 0);
  let currency: Currency;
  if (KW.lbp.test(totalLine) && !KW.usd.test(totalLine)) currency = "LBP";
  else if (KW.usd.test(totalLine) && !KW.lbp.test(totalLine)) currency = "USD";
  else if (KW.lbp.test(zoneText) && !KW.usd.test(zoneText)) currency = "LBP";
  else if (KW.usd.test(zoneText) && !KW.lbp.test(zoneText)) currency = "USD";
  else {
    const big = zoneAmounts.filter((a) => a >= 10000).length;
    currency = big >= Math.max(1, zoneAmounts.length / 2) ? "LBP" : "USD";
  }

  const lines: ParsedLine[] = [];
  const adjustments: ParsedAdjustment[] = [];
  const skipped: string[] = [];
  const printedTotal = totalIdx >= 0 ? fmt(tokenize(totalLine).filter((t) => t.amount !== null).at(-1)!.amount!, currency) : "";

  for (let i = start; i < end; i++) {
    const line = textLines[i];
    const toks = tokenize(line);
    const amounts = toks.filter((t) => t.amount !== null);
    const last = amounts.at(-1);

    if (KW.subtotal.test(line)) continue; // recomputed from the items
    if (last && last.amount !== 0) {
      const value = fmt(last.amount!, currency);
      if (KW.discount.test(line)) {
        adjustments.push({ kind: "discount", label: "Discount", amount: value });
        continue;
      }
      if (KW.service.test(line) && !KW.skip.test(line)) {
        adjustments.push({ kind: "service_charge", label: "Service charge", amount: value });
        continue;
      }
      if (KW.tax.test(line)) {
        // In Lebanon VAT/TVA is already inside the item prices: never add it again.
        skipped.push(line);
        continue;
      }
      if (KW.tip.test(line)) {
        adjustments.push({ kind: "printed_tip", label: "Tip already on the receipt", amount: value });
        continue;
      }
    }
    if (!last || !LETTERS.test(line) || KW.skip.test(line)) {
      if (line.length > 2 && LETTERS.test(line)) skipped.push(line);
      continue;
    }
    if (last.amount! <= 0) continue; // "1 @ 0.00 0.00" add-ons, refunds

    // ---- an item line: [qty] [x] name … [unit] total
    let quantity = 1;
    let qtyFound = false;
    let rest = toks;
    const first = toks[0];
    if (first.amount !== null && Number.isInteger(first.amount) && first.amount >= 1 && first.amount <= 99 && !first.decimals && toks.length > 2) {
      quantity = first.amount;
      qtyFound = true;
      rest = toks.slice(1);
      if (/^[xX×]$/.test(rest[0]?.text ?? "")) rest = rest.slice(1);
    } else {
      const q = toks.findIndex((t) => /^(?:[xX×](\d{1,2})|(\d{1,2})[xX×])$/.test(t.text));
      if (q >= 0) {
        const m = /^(?:[xX×](\d{1,2})|(\d{1,2})[xX×])$/.exec(toks[q].text)!;
        quantity = Number(m[1] ?? m[2]);
        qtyFound = true;
        rest = toks.filter((_, k) => k !== q);
      }
    }

    const firstPrice = rest.findIndex((t) => t.amount !== null);
    const prices = rest.slice(firstPrice).filter((t) => t.amount !== null && t.amount > 0);
    const name = cleanName(rest.slice(0, firstPrice < 0 ? rest.length : firstPrice).map((t) => t.text));
    const total = prices.at(-1);
    if (!total || firstPrice <= 0 || !plausibleName(name)) {
      skipped.push(line);
      continue;
    }
    const unit = prices.length >= 2 ? prices.at(-2)! : null;
    const consistent = unit ? Math.abs(unit.amount! * quantity - total.amount!) < 0.005 : true;
    lines.push({
      name,
      quantity,
      unitPrice: unit ? fmt(unit.amount!, currency) : quantity === 1 ? fmt(total.amount!, currency) : "",
      lineTotal: fmt(total.amount!, currency),
      flagged: !consistent || (!qtyFound && /\d/.test(name)),
    });
  }

  return { currency, lines, adjustments, printedTotal, exchangeRate, skipped };
}
