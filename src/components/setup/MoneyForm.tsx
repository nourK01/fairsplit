"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { SUGGESTED_LBP_PER_USD } from "@/lib/config";
import { convert, formatRate, parseRate } from "@/lib/engine/currency";
import { dualText } from "@/lib/dual";
import { formatMoney, roundDiv } from "@/lib/engine/money";
import { Dual } from "../Dual";
import { bpToPercent, percentToBp } from "@/lib/setup-schemas";
import { confirmRate, saveMoney } from "@/server/actions/setup";
import type { SetupData } from "@/server/setup-data";
import { ActionBar, Badge, Button, Card, cx, Field, inputClass, Notice } from "../ui";
import { stepHref } from "./steps";

type Rule = "proportional" | "equal";

export function MoneyForm({ data }: { data: SetupData }) {
  const router = useRouter();
  const outingId = data.outing.id;
  const currency = data.outing.accountingCurrency;
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const [tip, setTip] = useState(bpToPercent(data.outing.tipRateBp));
  const [unit, setUnit] = useState<1 | 1000 | 5000 | 10000>(
    ([1, 1000, 5000, 10000] as const).find((u) => u === data.outing.lbpPaymentUnit) ?? 1000,
  );
  const additive = data.receipt.adjustments.filter((a) => a.treatment === "additive");
  const [rules, setRules] = useState<Record<string, Rule>>(
    Object.fromEntries(additive.map((a) => [a.id, a.rule === "equal" ? "equal" : "proportional"])),
  );

  const cakeMinor = BigInt(data.outing.cakeAmountMinor);
  // Always confirmed: every amount is shown in dollars with LBP next to it.
  const needsRate = true;
  const [rate, setRate] = useState(data.rate ?? SUGGESTED_LBP_PER_USD);
  const parsedRate = parseRate(rate);

  // Live preview of the extra tip: on items after discounts, cake excluded.
  const tipBp = percentToBp(tip);
  const base =
    data.receipt.lines.filter((l) => !l.isCake).reduce((s, l) => s + BigInt(l.lineTotalMinor), 0n) +
    data.receipt.adjustments
      .filter((a) => a.kind === "discount" && a.treatment === "additive")
      .reduce((s, a) => s + BigInt(a.amountMinor), 0n);
  const tipTotal = tipBp === null || base <= 0n ? null : roundDiv(BigInt(tipBp) * base, 10_000n);
  const existingService = data.receipt.adjustments.filter(
    (a) => (a.kind === "service_charge" || a.kind === "printed_tip") && a.treatment === "additive",
  );

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (tipBp === null) return setError("Enter the tip as a percentage, e.g. 10 or 12.5.");
    start(async () => {
      if (needsRate) {
        if (!parsedRate) return setError("Enter the exchange rate as LBP per 1 USD, e.g. 89000.");
        const r = await confirmRate(outingId, rate);
        if (!r.ok) return setError(r.error);
      }
      const res = await saveMoney(outingId, {
        tipPercent: tip,
        lbpPaymentUnit: currency === "LBP" ? unit : 1,
        rules: Object.entries(rules).map(([id, rule]) => ({ id, rule })),
      });
      if (!res.ok) return setError(res.error);
      router.push(stepHref(outingId, "share"));
    });
  }

  return (
    <form onSubmit={submit} className="space-y-6" noValidate>
      <Card className="space-y-3">
        <Field
          label="Extra tip for the staff"
          htmlFor="tip"
          hint={
            tipTotal !== null
              ? `About ${dualText(tipTotal, parsedRate ? rate : null)} in total, split by what each person ordered. Not added to the cake.`
              : "Split by what each person ordered. Not added to the cake."
          }
          error={tip && tipBp === null ? "Use a number like 10 or 12.5." : null}
        >
          <div className="flex items-center gap-2">
            <input id="tip" inputMode="decimal" className={inputClass} value={tip} onChange={(e) => setTip(e.target.value)} />
            <span className="text-gray-600">%</span>
          </div>
        </Field>
        {existingService.length > 0 && tipBp !== 0 && (
          <Notice tone="warning">
            The receipt already includes{" "}
            {existingService.map((a) => `${a.label.toLowerCase()} (${dualText(BigInt(a.amountMinor), data.rate)})`).join(" and ")}.
            FairSplit will add this {tip || 0}% tip on top. Set it to 0 if you don&apos;t want both.
          </Notice>
        )}
      </Card>

      {additive.length > 0 && (
        <Card className="space-y-4">
          <h2 className="font-semibold">How to split the receipt&apos;s charges</h2>
          {additive.map((a) => (
            <fieldset key={a.id} className="space-y-2">
              <legend className="text-sm font-medium">
                {a.label} · <Dual usd={a.amountMinor} rate={parsedRate ? rate : null} />
              </legend>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    ["proportional", "By what each person ordered"],
                    ["equal", "Equally among everyone"],
                  ] as [Rule, string][]
                ).map(([value, label]) => (
                  <button
                    type="button"
                    key={value}
                    aria-pressed={rules[a.id] === value}
                    onClick={() => setRules((r) => ({ ...r, [a.id]: value }))}
                    className={cx(
                      "min-h-12 rounded-[10px] border px-3 py-2 text-sm font-medium",
                      rules[a.id] === value ? "border-navy-900 bg-navy-900 text-white" : "border-gray-200 bg-white",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </fieldset>
          ))}
          <p className="text-sm text-gray-600">Birthday guests&apos; share of these goes to everyone else, like their food.</p>
        </Card>
      )}

      {needsRate && (
        <Card className="space-y-3">
          <Field
            label="Dollar rate"
            htmlFor="rate"
            hint={parsedRate ? `${formatRate(parsedRate)} · used to show LBP next to every dollar amount` : undefined}
            error={rate && !parsedRate ? "Enter LBP per 1 USD, e.g. 89000." : null}
          >
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-gray-600">1 USD =</span>
              <input id="rate" inputMode="decimal" className={inputClass} value={rate} onChange={(e) => setRate(e.target.value)} />
              <span className="shrink-0 text-gray-600">LBP</span>
            </div>
          </Field>
          {data.rate ? <Badge tone="success">Confirmed earlier</Badge> : <Badge tone="warning">Saving confirms this rate</Badge>}
          {parsedRate && data.outing.cakeSource === "separate" && cakeMinor > 0n && data.outing.cakeCurrency !== currency && (
            <p className="text-sm text-gray-600">
              The cake ({formatMoney(cakeMinor, data.outing.cakeCurrency)}) counts as{" "}
              {formatMoney(convert(cakeMinor, data.outing.cakeCurrency, currency, parsedRate).amount, currency)}.
            </p>
          )}
        </Card>
      )}

      {currency === "LBP" && (
        <Card className="space-y-3">
          <Field label="Round what each person pays to" hint="Totals are rounded fairly so they still add up exactly. Any extra goes to the tip and is shown.">
            <div className="grid grid-cols-2 gap-2">
              {([1000, 5000, 10000, 1] as const).map((u) => (
                <button
                  type="button"
                  key={u}
                  aria-pressed={unit === u}
                  onClick={() => setUnit(u)}
                  className={cx(
                    "h-12 rounded-[10px] border text-sm font-medium",
                    unit === u ? "border-navy-900 bg-navy-900 text-white" : "border-gray-200 bg-white",
                  )}
                >
                  {u === 1 ? "Exact amount" : `${u.toLocaleString("en")} LBP`}
                </button>
              ))}
            </div>
          </Field>
        </Card>
      )}

      {error && <Notice tone="danger">{error}</Notice>}
      <ActionBar>
        <Button variant="secondary" onClick={() => router.push(stepHref(outingId, "receipt"))}>
          Back
        </Button>
        <Button type="submit" className="flex-1" disabled={pending}>
          {pending ? "Saving…" : "Looks right"}
        </Button>
      </ActionBar>
    </form>
  );
}
