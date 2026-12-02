"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { SUGGESTED_LBP_PER_USD } from "@/lib/config";
import { convert, formatRate, parseRate } from "@/lib/engine/currency";
import { abs, type Currency, formatMoney, parseMoney, toDecimalString } from "@/lib/engine/money";
import type { AdjustmentInput, LineInput } from "@/lib/setup-schemas";
import { confirmRate, confirmReceipt, saveReceipt, unlockReceipt } from "@/server/actions/setup";
import type { SetupData } from "@/server/setup-data";
import { guessCategory, itemName } from "@/lib/names";
import type { ParsedReceipt } from "@/lib/receipt-parser";
import { ActionBar, Badge, Button, Card, cx, Field, inputClass, Notice } from "../ui";
import { ReceiptScanner } from "./ReceiptScanner";
import { Dual } from "../Dual";
import { stepHref } from "./steps";

type Category = LineInput["category"];
type Kind = AdjustmentInput["kind"];

interface LineRow {
  key: string;
  name: string;
  category: Category;
  quantity: string;
  unitPrice: string;
  lineTotal: string;
  totalTouched: boolean;
  currency: Currency;
  isCake: boolean;
  /** Set by scanning when the row needs a human look. */
  flagged?: boolean;
}

interface AdjRow {
  key: string;
  kind: Kind;
  label: string;
  amount: string;
  includedInPrices: boolean;
  rule: "proportional" | "equal";
}

const KIND_LABEL: Record<Kind, string> = {
  tax: "VAT / tax",
  service_charge: "Service charge",
  discount: "Discount",
  printed_tip: "Tip already on the receipt",
  other: "Other charge",
};

const CATEGORY_LABEL: Record<Category, string> = {
  food: "Food",
  drink: "Drink",
  shisha: "Shisha",
  dessert: "Dessert",
  other: "Other",
};

let seq = 0;
const key = () => `k${seq++}`;

function emptyLine(currency: Currency): LineRow {
  return { key: key(), name: "", category: "food", quantity: "1", unitPrice: "", lineTotal: "", totalTouched: false, currency, isCake: false };
}

/** qty × unit price as an input string, or "" when not computable. */
function product(qty: string, unit: string, currency: Currency): string {
  const q = Number(qty);
  const u = parseMoney(unit, currency);
  if (!Number.isInteger(q) || q < 1 || u === null || u < 0n) return "";
  return toDecimalString(u * BigInt(q), currency);
}

export function ReceiptEditor({ data }: { data: SetupData }) {
  const router = useRouter();
  const outingId = data.outing.id;
  const locked = data.receipt.status === "confirmed";
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  // `currency` here = what the receipt is printed in. Bills are always in USD.
  const original = data.receipt.original;
  const [currency, setCurrency] = useState<Currency>(
    data.receipt.printedCurrency ?? original?.currency ?? data.outing.accountingCurrency,
  );
  const [lines, setLines] = useState<LineRow[]>(() =>
    data.receipt.lines.length
      ? data.receipt.lines.map((l) => {
          const total = toDecimalString(BigInt(l.origLineTotalMinor), l.origCurrency);
          const unit = l.origUnitMinor === null ? "" : toDecimalString(BigInt(l.origUnitMinor), l.origCurrency);
          return {
            key: key(),
            name: l.name,
            category: l.category,
            quantity: String(l.quantity),
            unitPrice: unit,
            lineTotal: total,
            totalTouched: unit === "" || product(String(l.quantity), unit, l.origCurrency) !== total,
            currency: l.origCurrency,
            isCake: l.isCake,
          };
        })
      : [emptyLine(data.outing.accountingCurrency)],
  );
  const [adjustments, setAdjustments] = useState<AdjRow[]>(() =>
    data.receipt.adjustments.map((a, i) => {
      // show charges in the currency they were printed in
      const orig = original?.adjustments[i];
      return {
        key: key(),
        kind: a.kind,
        label: a.label,
        amount:
          orig !== undefined && original
            ? toDecimalString(abs(BigInt(orig)), original.currency)
            : toDecimalString(abs(BigInt(a.amountMinor)), data.outing.accountingCurrency),
        includedInPrices: a.treatment === "included_in_prices",
        rule: a.rule === "equal" ? "equal" : "proportional",
      };
    }),
  );
  const [printedTotal, setPrintedTotal] = useState(
    original?.printedTotal != null
      ? toDecimalString(BigInt(original.printedTotal), original.currency)
      : data.receipt.printedTotalMinor === null
        ? ""
        : toDecimalString(BigInt(data.receipt.printedTotalMinor), data.outing.accountingCurrency),
  );
  const [mixed, setMixed] = useState(() => {
    const printedIn = data.receipt.printedCurrency ?? original?.currency ?? data.outing.accountingCurrency;
    return data.receipt.lines.some((l) => l.origCurrency !== printedIn);
  });
  const [rate, setRate] = useState(data.rate ?? SUGGESTED_LBP_PER_USD);
  const [savedRate, setSavedRate] = useState(data.rate);
  const [scanNote, setScanNote] = useState<string | null>(null);
  // Photo-first: a fresh receipt starts with just the camera button.
  const [photoFirst, setPhotoFirst] = useState(() => data.receipt.lines.length === 0);

  /** Fill the editor from a scan. Replaces the draft rows; nothing is saved until confirmed. */
  function applyScan(r: ParsedReceipt) {
    const hadRows = lines.some((l) => l.name.trim() || l.lineTotal.trim());
    if (hadRows && !window.confirm("Replace the items you've already entered with the scanned ones?")) return;
    setCurrency(r.currency);
    setMixed(false);
    setLines(
      r.lines.map((l) => ({
        key: key(),
        name: itemName(l.name),
        category: guessCategory(l.name),
        quantity: String(l.quantity),
        unitPrice: l.unitPrice,
        lineTotal: l.lineTotal,
        totalTouched: true,
        currency: r.currency,
        isCake: false,
        flagged: l.flagged,
      })),
    );
    setAdjustments(
      r.adjustments.map((a) => ({
        key: key(),
        kind: a.kind,
        label: KIND_LABEL[a.kind],
        amount: a.amount,
        includedInPrices: false,
        rule: "proportional" as const,
      })),
    );
    if (r.printedTotal) setPrintedTotal(r.printedTotal);
    // Use the shop's own printed rate ("Our Exchange Rate is LBP 89,500") as the suggestion.
    if (r.exchangeRate) setRate(r.exchangeRate);
    const flagged = r.lines.filter((l) => l.flagged).length;
    setScanNote(
      `Found ${r.lines.length} item${r.lines.length === 1 ? "" : "s"}${flagged ? `, ${flagged} highlighted to check` : ""}. ` +
        "Glance over them against the photo, then tap Confirm receipt. " +
        (r.printedTotal ? "" : "Enter the printed total at the bottom first. "),
    );
    setPhotoFirst(false);
  }

  const otherCurrency: Currency = currency === "USD" ? "LBP" : "USD";
  const parsedRate = parseRate(rate);
  const rateConfirmed = savedRate !== null && parsedRate !== null && parseRate(savedRate) !== null &&
    parsedRate.num * parseRate(savedRate)!.den === parseRate(savedRate)!.num * parsedRate.den;

  // ---------------------------------------------------------------- live reconciliation
  const check = useMemo(() => {
    let computed = 0n;
    let incomplete = false;
    for (const l of lines) {
      if (!l.name.trim() && !l.lineTotal.trim()) continue;
      const t = parseMoney(l.lineTotal, l.currency);
      if (t === null || t < 0n) { incomplete = true; continue; }
      if (l.currency !== currency) {
        if (!parsedRate) { incomplete = true; continue; }
        computed += convert(t, l.currency, currency, parsedRate).amount;
      } else computed += t;
    }
    for (const a of adjustments) {
      if (a.includedInPrices) continue;
      const v = parseMoney(a.amount, currency);
      if (v === null || v < 0n) { incomplete = true; continue; }
      computed += a.kind === "discount" ? -v : v;
    }
    const printed = parseMoney(printedTotal, currency);
    return { computed, printed, incomplete, diff: printed === null ? null : computed - printed };
  }, [lines, adjustments, printedTotal, currency, parsedRate]);

  // ---------------------------------------------------------------- editing helpers
  const setLine = (k: string, patch: Partial<LineRow>) =>
    setLines((rows) =>
      rows.map((r) => {
        if (r.key !== k) return r;
        const next = { ...r, ...patch, flagged: false }; // editing a row counts as checking it
        if (!next.totalTouched && ("quantity" in patch || "unitPrice" in patch || "currency" in patch)) {
          next.lineTotal = product(next.quantity, next.unitPrice, next.currency);
        }
        return next;
      }),
    );
  const setAdj = (k: string, patch: Partial<AdjRow>) =>
    setAdjustments((rows) => rows.map((r) => (r.key === k ? { ...r, ...patch } : r)));

  function addDifference() {
    if (check.diff === null || check.diff === 0n) return;
    setAdjustments((rows) => [
      ...rows,
      {
        key: key(),
        kind: check.diff! < 0n ? "other" : "discount",
        label: "Difference to printed total",
        amount: toDecimalString(abs(check.diff!), currency),
        includedInPrices: false,
        rule: "proportional",
      },
    ]);
  }

  function payload() {
    return {
      currency,
      printedTotal,
      lines: lines
        .filter((l) => l.name.trim() || l.lineTotal.trim())
        .map((l) => ({
          name: l.name,
          category: l.category,
          quantity: Number(l.quantity),
          unitPrice: l.unitPrice,
          lineTotal: l.lineTotal,
          currency: mixed ? l.currency : currency,
          isCake: l.isCake,
        })),
      adjustments: adjustments.map((a) => ({
        kind: a.kind,
        label: a.label.trim() || KIND_LABEL[a.kind],
        amount: a.amount,
        includedInPrices: a.includedInPrices,
        rule: a.rule,
      })),
    };
  }

  async function ensureRate(): Promise<boolean> {
    const needed = currency === "LBP" || (mixed && lines.some((l) => l.currency === "LBP"));
    if (!needed || rateConfirmed) return true;
    const res = await confirmRate(outingId, rate);
    if (!res.ok) { setError(res.error); return false; }
    setSavedRate(res.rate);
    return true;
  }

  function save(thenConfirm: boolean) {
    setError(null);
    setSaved(null);
    start(async () => {
      if (!(await ensureRate())) return;
      const res = await saveReceipt(outingId, payload());
      if (!res.ok) return setError(res.error);
      if (!thenConfirm) {
        setSaved("Draft saved.");
        return;
      }
      const c = await confirmReceipt(outingId);
      if (!c.ok) return setError(c.error);
      router.push(stepHref(outingId, "money"));
      router.refresh();
    });
  }

  function unlock() {
    setError(null);
    start(async () => {
      const res = await unlockReceipt(outingId);
      if (!res.ok) return setError(res.error);
      router.refresh();
    });
  }

  // ---------------------------------------------------------------- locked view
  if (locked) {
    return (
      <div className="space-y-4">
        <Notice tone="success">
          ✓ Receipt confirmed. It matches the printed total of{" "}
          <Dual usd={data.receipt.printedTotalMinor ?? "0"} rate={savedRate} lbp={original?.currency === "LBP" ? original.printedTotal : null} />.
        </Notice>
        <Card className="divide-y divide-gray-200 p-0">
          {data.receipt.lines.map((l) => (
            <div key={l.id} className="flex items-baseline justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="truncate font-medium" dir="auto">{l.isCake ? "🎂 " : ""}{l.name}</p>
                <p className="text-sm text-gray-600">× {l.quantity}</p>
              </div>
              <Dual stacked usd={l.lineTotalMinor} rate={savedRate} lbp={l.origCurrency === "LBP" ? l.origLineTotalMinor : null} />
            </div>
          ))}
          {data.receipt.adjustments.map((a, i) => (
            <div key={a.id} className="flex items-baseline justify-between gap-3 px-4 py-3 text-gray-600">
              <p>{a.label}{a.treatment === "included_in_prices" ? " (included in prices)" : ""}</p>
              <Dual stacked usd={a.amountMinor} rate={savedRate} lbp={original?.currency === "LBP" ? (original.adjustments[i] ?? null) : null} />
            </div>
          ))}
        </Card>
        {error && <Notice tone="danger">{error}</Notice>}
        <ActionBar>
          <Button variant="secondary" onClick={unlock} disabled={pending}>Edit receipt</Button>
          <Button className="flex-1" onClick={() => router.push(stepHref(outingId, "money"))}>Next</Button>
        </ActionBar>
      </div>
    );
  }

  // ---------------------------------------------------------------- editor
  const status =
    check.printed === null
      ? { tone: "info" as const, text: "Enter the printed total to check your entries." }
      : check.incomplete
        ? { tone: "warning" as const, text: "Some amounts are missing or not valid yet." }
        : check.diff === 0n
          ? { tone: "success" as const, text: `✓ Matches the printed total of ${formatMoney(check.printed, currency)}` }
          : { tone: "warning" as const, text: `Off by ${formatMoney(abs(check.diff!), currency)} — your entries add up to ${formatMoney(check.computed, currency)}` };

  const scanner = <ReceiptScanner outingId={outingId} onResult={applyScan} prominent={photoFirst} />;

  if (photoFirst) {
    return (
      <div className="space-y-4">
        {/* same child position as the review layout, so the scanner (and its photo preview) is kept */}
        {null}
        {scanner}
        <button type="button" className="w-full py-3 text-center text-sm font-medium text-blue-600" onClick={() => setPhotoFirst(false)}>
          No photo? Type the items instead
        </button>
        <ActionBar>
          <Button variant="secondary" className="flex-1" onClick={() => router.push(stepHref(outingId, "people"))}>
            Back
          </Button>
        </ActionBar>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {scanNote && <Notice tone={check.diff === 0n && !check.incomplete ? "success" : "warning"}>{check.diff === 0n && !check.incomplete ? `✓ ${scanNote}` : scanNote}</Notice>}
      {scanner}

      <Card className="space-y-3">
        <Field label="Receipt printed in" hint="Everyone's bill is in US dollars. LBP amounts are converted at the rate below and shown next to the dollars.">
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Receipt currency">
            {(["USD", "LBP"] as Currency[]).map((c) => (
              <button
                type="button"
                key={c}
                role="radio"
                aria-checked={currency === c}
                onClick={() => {
                  setCurrency(c);
                  if (!mixed) setLines((rows) => rows.map((r) => ({ ...r, currency: c })));
                }}
                className={cx(
                  "h-12 rounded-[10px] border font-medium",
                  currency === c ? "border-navy-900 bg-navy-900 text-white" : "border-gray-200 bg-white text-navy-900",
                )}
              >
                {c === "USD" ? "US dollars ($)" : "Lebanese pounds (LBP)"}
              </button>
            ))}
          </div>
        </Field>
        <label className="flex items-center gap-3 text-sm">
          <input
            type="checkbox"
            className="size-5"
            checked={mixed}
            onChange={(e) => {
              setMixed(e.target.checked);
              if (!e.target.checked) setLines((rows) => rows.map((r) => ({ ...r, currency })));
            }}
          />
          Some prices are in {otherCurrency === "LBP" ? "Lebanese pounds" : "US dollars"}
        </label>
        {(currency === "LBP" || mixed) && (
          <Field
            label="Dollar rate"
            htmlFor="rate"
            hint={parsedRate ? `${formatRate(parsedRate)} · use the rate printed on the receipt if there is one.` : undefined}
            error={rate && !parsedRate ? "Enter LBP per 1 USD, e.g. 89000." : null}
          >
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-gray-600">1 USD =</span>
              <input
                id="rate"
                inputMode="decimal"
                className={inputClass}
                value={rate}
                onChange={(e) => setRate(e.target.value)}
              />
              <span className="shrink-0 text-gray-600">LBP</span>
            </div>
            {rateConfirmed ? <Badge tone="success">Confirmed</Badge> : <Badge tone="warning">Will be confirmed when you save</Badge>}
          </Field>
        )}
      </Card>

      <section className="space-y-3" aria-label="Items">
        <h2 className="font-semibold">Items</h2>
        {lines.map((l, i) => {
          const totalMismatch =
            l.totalTouched && l.unitPrice.trim() !== "" && product(l.quantity, l.unitPrice, l.currency) !== "" &&
            product(l.quantity, l.unitPrice, l.currency) !== toDecimalString(parseMoney(l.lineTotal, l.currency) ?? -1n, l.currency);
          return (
            <Card key={l.key} className={cx("space-y-3", l.flagged && "border-2 border-warning")}>
              {l.flagged && <p className="text-sm font-medium text-warning">Check this line against the photo.</p>}
              <div className="flex gap-2">
                <input
                  aria-label={`Item ${i + 1} name`}
                  placeholder="Item name, e.g. Grilled chicken"
                  className={inputClass}
                  value={l.name}
                  onChange={(e) => setLine(l.key, { name: e.target.value })}
                  maxLength={120}
                  dir="auto"
                  autoComplete="off"
                />
                <Button
                  variant="ghost"
                  className="px-3"
                  aria-label={`Remove ${l.name || `item ${i + 1}`}`}
                  onClick={() => setLines((rows) => (rows.length > 1 ? rows.filter((r) => r.key !== l.key) : [emptyLine(currency)]))}
                >
                  ✕
                </Button>
              </div>
              <div className="grid grid-cols-[5rem_1fr_1fr] gap-2">
                <Field label="Qty" htmlFor={`${l.key}-q`}>
                  <input
                    id={`${l.key}-q`}
                    inputMode="numeric"
                    className={inputClass}
                    value={l.quantity}
                    onChange={(e) => setLine(l.key, { quantity: e.target.value.replace(/\D/g, "") })}
                  />
                </Field>
                <Field label="Price each" htmlFor={`${l.key}-u`}>
                  <input
                    id={`${l.key}-u`}
                    inputMode="decimal"
                    className={inputClass}
                    value={l.unitPrice}
                    onChange={(e) => setLine(l.key, { unitPrice: e.target.value })}
                  />
                </Field>
                <Field label="Line total" htmlFor={`${l.key}-t`}>
                  <input
                    id={`${l.key}-t`}
                    inputMode="decimal"
                    className={inputClass}
                    value={l.lineTotal}
                    onChange={(e) => setLine(l.key, { lineTotal: e.target.value, totalTouched: e.target.value.trim() !== "" })}
                  />
                </Field>
              </div>
              {totalMismatch && (
                <p className="text-sm text-warning">Line total isn&apos;t quantity × price. Keep it if that&apos;s what the receipt says.</p>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <select
                  aria-label={`Item ${i + 1} category`}
                  className={`${inputClass} h-10 w-auto`}
                  value={l.category}
                  onChange={(e) => setLine(l.key, { category: e.target.value as Category })}
                >
                  {Object.entries(CATEGORY_LABEL).map(([v, label]) => (
                    <option key={v} value={v}>{label}</option>
                  ))}
                </select>
                {mixed && (
                  <select
                    aria-label={`Item ${i + 1} currency`}
                    className={`${inputClass} h-10 w-auto`}
                    value={l.currency}
                    onChange={(e) => setLine(l.key, { currency: e.target.value as Currency })}
                  >
                    <option value="USD">USD</option>
                    <option value="LBP">LBP</option>
                  </select>
                )}
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-5"
                    checked={l.isCake}
                    onChange={(e) => setLine(l.key, { isCake: e.target.checked })}
                  />
                  🎂 This is the birthday cake
                </label>
              </div>
              {l.currency === "LBP" && parsedRate && parseMoney(l.lineTotal, "LBP") !== null && (
                <p className="money text-sm text-gray-600">
                  {formatMoney(parseMoney(l.lineTotal, "LBP")!, "LBP")} ≈{" "}
                  <strong className="text-navy-900">{formatMoney(convert(parseMoney(l.lineTotal, "LBP")!, "LBP", "USD", parsedRate).amount, "USD")}</strong>
                </p>
              )}
            </Card>
          );
        })}
        <Button variant="secondary" className="w-full" onClick={() => setLines((rows) => [...rows, emptyLine(currency)])}>
          + Add item
        </Button>
        {lines.some((l) => l.isCake) && data.outing.cakeSource === "separate" && data.outing.cakeAmountMinor !== "0" && (
          <Notice tone="warning">
            You marked the cake as on the receipt, so the separate cake price you entered earlier will be removed. That way it isn&apos;t charged twice.
          </Notice>
        )}
      </section>

      <section className="space-y-3" aria-label="Service charge and discounts">
        <h2 className="font-semibold">Service charge & discounts</h2>
        <p className="text-sm text-gray-600">VAT is already included in the item prices, so it isn&apos;t added here.</p>
        {adjustments.map((a) => (
          <Card key={a.key} className="space-y-3">
            <div className="flex gap-2">
              <select
                aria-label="Charge type"
                className={inputClass}
                value={a.kind}
                onChange={(e) => {
                  const kind = e.target.value as Kind;
                  setAdj(a.key, { kind, label: KIND_LABEL[kind], includedInPrices: kind === "tax" || kind === "service_charge" ? a.includedInPrices : false });
                }}
              >
                {Object.entries(KIND_LABEL).filter(([v]) => v !== "tax" || a.kind === "tax").map(([v, label]) => (
                  <option key={v} value={v}>{label}</option>
                ))}
              </select>
              <Button variant="ghost" className="px-3" aria-label={`Remove ${a.label}`} onClick={() => setAdjustments((rows) => rows.filter((r) => r.key !== a.key))}>
                ✕
              </Button>
            </div>
            <Field label={a.kind === "discount" ? "Amount taken off" : "Amount"} htmlFor={`${a.key}-amt`}>
              <input
                id={`${a.key}-amt`}
                inputMode="decimal"
                className={inputClass}
                value={a.amount}
                onChange={(e) => setAdj(a.key, { amount: e.target.value })}
              />
            </Field>
            {(a.kind === "tax" || a.kind === "service_charge") && (
              <label className="flex items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  className="size-5"
                  checked={a.includedInPrices}
                  onChange={(e) => setAdj(a.key, { includedInPrices: e.target.checked })}
                />
                Already included in the item prices (not added on top)
              </label>
            )}
          </Card>
        ))}
        <Button
          variant="secondary"
          className="w-full"
          onClick={() => setAdjustments((rows) => [...rows, { key: key(), kind: "service_charge", label: KIND_LABEL.service_charge, amount: "", includedInPrices: false, rule: "proportional" }])}
        >
          + Add service charge or discount
        </Button>
      </section>

      <Card className="space-y-3">
        <Field label={`Total printed on the receipt (${currency})`} htmlFor="printed">
          <input
            id="printed"
            inputMode="decimal"
            className={inputClass}
            value={printedTotal}
            onChange={(e) => setPrintedTotal(e.target.value)}
          />
        </Field>
        {currency === "LBP" && parsedRate && check.printed !== null && (
          <p className="money text-sm text-gray-600">
            {formatMoney(check.printed, "LBP")} ={" "}
            <strong className="text-navy-900">{formatMoney(convert(check.printed, "LBP", "USD", parsedRate).amount, "USD")}</strong> at{" "}
            {formatRate(parsedRate).replace("1 USD = ", "")}
          </p>
        )}
        <Notice tone={status.tone}>{status.text}</Notice>
        {check.diff !== null && check.diff !== 0n && !check.incomplete && (
          <Button variant="ghost" className="px-2" onClick={addDifference}>
            Add the {formatMoney(abs(check.diff), currency)} difference as an adjustment
          </Button>
        )}
      </Card>

      {error && <Notice tone="danger">{error}</Notice>}
      {saved && <Notice tone="success">{saved}</Notice>}
      <ActionBar>
        <Button variant="secondary" onClick={() => save(false)} disabled={pending}>
          Save draft
        </Button>
        <Button className="flex-1" onClick={() => save(true)} disabled={pending || check.diff !== 0n || check.incomplete}>
          {pending ? "Saving…" : "Confirm receipt"}
        </Button>
      </ActionBar>
    </div>
  );
}
