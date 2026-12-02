"use client";

import { lbpFor } from "@/lib/dual";
import { type Currency, formatMoney } from "@/lib/engine/money";
import { itemName } from "@/lib/names";
import type { BillData } from "@/server/state";
import { Dual } from "../Dual";
import { Badge, cx } from "../ui";

function Row({ label, value, muted }: { label: React.ReactNode; value: React.ReactNode; muted?: boolean }) {
  return (
    <div className={cx("flex items-baseline justify-between gap-4 py-2", muted && "text-gray-600")}>
      <span>{label}</span>
      <span className="shrink-0 text-right">{value}</span>
    </div>
  );
}

/** The big "You owe" figure: dollars, with LBP right under it. */
function BigTotal({ usd, rate, currency }: { usd: string; rate: string | null; currency: Currency }) {
  const v = BigInt(usd);
  const lbp = currency === "USD" && v !== 0n ? lbpFor(v, rate) : null;
  return (
    <div className="money">
      <p className="text-4xl font-bold tracking-tight">{formatMoney(v, currency)}</p>
      {lbp !== null && <p className="text-base text-white/80">≈ {formatMoney(lbp, "LBP")}</p>}
    </div>
  );
}

export function BillView({
  bill,
  currency,
  lineNames,
  isFinal,
  tipPercent,
  name,
  rate = null,
}: {
  bill: BillData;
  currency: Currency;
  lineNames: Record<string, string>;
  isFinal: boolean;
  tipPercent: string;
  name: string;
  /** "LBP per 1 USD" — shows LBP next to every dollar amount. */
  rate?: string | null;
}) {
  const m = (s: string) =>
    currency === "USD" ? <Dual usd={s} rate={rate} /> : <span className="money">{formatMoney(BigInt(s), currency)}</span>;
  const discount = BigInt(bill.discount);
  const rounding = BigInt(bill.rounding);
  const charges = BigInt(bill.chargesTotal);
  const first = name.split(" ")[0];

  const items = (
    <ul className="divide-y divide-gray-200">
      {bill.items.length === 0 && <li className="py-2 text-gray-600">Nothing picked.</li>}
      {bill.items.map((i, idx) => (
        <li key={`${i.lineId}-${i.allocationId}-${idx}`} className="flex items-baseline justify-between gap-4 py-2">
          <span dir="auto" className="min-w-0">
            <span className="font-medium">{itemName(lineNames[i.lineId] ?? "Item")}</span>
            <span className="text-gray-600">
              {" "}× {i.units}
              {i.sharedWith > 1 && ` · split ${i.sharedWith} ways`}
            </span>
          </span>
          <span className="shrink-0">{m(i.amount)}</span>
        </li>
      ))}
    </ul>
  );

  if (bill.isBirthday) {
    return (
      <div className="space-y-4">
        <div className="rounded-[16px] bg-navy-900 p-5 text-center text-white">
          <p className="text-4xl" aria-hidden>🎂</p>
          <p className="mt-2 text-xl font-semibold">Happy birthday, {first}!</p>
          <p className="mt-1 text-white/80">You don&apos;t pay anything tonight. Everyone else has you covered.</p>
        </div>
        <div>
          <h3 className="mb-1 text-sm font-semibold uppercase tracking-wide text-gray-600">What you had</h3>
          {items}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* ---- the number that matters */}
      <div className="rounded-[16px] bg-navy-900 p-5 text-white">
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium text-white/80">{isFinal ? `${first}, you owe` : `${first}, you owe about`}</p>
          {isFinal ? <Badge tone="success">FINAL</Badge> : <Badge tone="warning">ESTIMATE</Badge>}
        </div>
        <div className="mt-2">
          <BigTotal usd={bill.owes} rate={rate} currency={currency} />
        </div>
        {!isFinal && <p className="mt-3 text-sm text-white/70">Can still change until the organizer finalizes the bill.</p>}
      </div>

      {/* ---- how we got there */}
      <div>
        <h3 className="mb-1 text-sm font-semibold uppercase tracking-wide text-gray-600">How it adds up</h3>
        <div className="divide-y divide-gray-200">
          <Row label="What you had" value={m(bill.grossConsumption)} />
          {discount !== 0n && <Row label="Discount" value={m(bill.discount)} />}
          {charges !== 0n && <Row label="Service charge" value={m(bill.chargesTotal)} />}
          <Row label={`Tip (${tipPercent}%)`} value={m(bill.tip)} />
          {bill.isContributor && BigInt(bill.birthdayShare) !== 0n && (
            <Row label="🎂 Your share of the birthday dinner" value={m(bill.birthdayShare)} />
          )}
          {bill.isContributor && BigInt(bill.cakeShare) !== 0n && <Row label="🎂 Your share of the cake" value={m(bill.cakeShare)} />}
          {rounding !== 0n && <Row label="Rounding" value={m(bill.rounding)} muted />}
        </div>
      </div>

      {/* ---- the items themselves */}
      <div>
        <h3 className="mb-1 text-sm font-semibold uppercase tracking-wide text-gray-600">Your items</h3>
        {items}
      </div>

      <p className="text-xs text-gray-600">
        Prices already include VAT. The {tipPercent}% tip is on what you had. The birthday dinner and the cake are split
        equally among everyone who isn&apos;t celebrating.
      </p>
    </div>
  );
}
