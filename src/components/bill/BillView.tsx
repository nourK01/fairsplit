"use client";

import { useState } from "react";
import { type Currency, formatMoney } from "@/lib/engine/money";
import type { BillData } from "@/server/state";
import { Dual } from "../Dual";
import { Badge, cx } from "../ui";

function Row({ label, value, strong, muted }: { label: string; value: React.ReactNode; strong?: boolean; muted?: boolean }) {
  return (
    <div className={cx("flex items-baseline justify-between gap-4 py-1.5", muted && "text-gray-600", strong && "font-semibold")}>
      <span>{label}</span>
      <span className="money shrink-0">{value}</span>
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
  const [details, setDetails] = useState(false);
  const m = (s: string) =>
    currency === "USD" ? <Dual usd={s} rate={rate} /> : <span className="money">{formatMoney(BigInt(s), currency)}</span>;
  const discount = BigInt(bill.discount);
  const rounding = BigInt(bill.rounding);

  const itemsList = (
    <ul className="space-y-1.5">
      {bill.items.length === 0 && <li className="text-gray-600">Nothing claimed.</li>}
      {bill.items.map((i, idx) => (
        <li key={`${i.lineId}-${i.allocationId}-${idx}`} className="flex justify-between gap-4">
          <span dir="auto">
            {lineNames[i.lineId] ?? "Item"} × {i.units}
            {i.sharedWith > 1 && <span className="text-gray-600"> · shared by {i.sharedWith}</span>}
          </span>
          <span className="money shrink-0">{m(i.amount)}</span>
        </li>
      ))}
    </ul>
  );

  if (bill.isBirthday) {
    return (
      <div className="space-y-4">
        <div className="rounded-[12px] bg-blue-50 p-4 text-center">
          <p className="text-3xl" aria-hidden>🎂</p>
          <p className="mt-1 text-lg font-semibold">Happy birthday, {name.split(" ")[0]}!</p>
          <p className="text-gray-600">You don&apos;t pay anything tonight. Everyone else covers your dinner.</p>
        </div>
        <div>
          <h3 className="mb-2 font-semibold">What you had</h3>
          {itemsList}
          {bill.items.length > 0 && <Row label="Your dinner came to" value={m(bill.restaurantCost)} muted />}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="font-semibold">{name}&apos;s bill</p>
        {isFinal ? <Badge tone="success">FINAL</Badge> : <Badge tone="warning">ESTIMATE</Badge>}
      </div>
      <div className="divide-y divide-gray-200">
        <div className="pb-2">
          <Row label="Your items" value={m(bill.grossConsumption)} />
          {discount !== 0n && <Row label="Discounts" value={m(bill.discount)} />}
          <Row label="Taxes & service" value={m(bill.chargesTotal)} />
          <Row label={`Extra tip (${tipPercent}%)`} value={m(bill.tip)} />
          {bill.isContributor && <Row label="🎂 Share of the birthday dinner" value={m(bill.birthdayShare)} />}
          {bill.isContributor && <Row label="🎂 Share of the cake" value={m(bill.cakeShare)} />}
          {rounding !== 0n && <Row label="Rounding" value={m(bill.rounding)} muted />}
        </div>
        <div className="pt-2 text-lg">
          <Row label={isFinal ? "TOTAL YOU OWE" : "YOU OWE (estimate)"} value={m(bill.owes)} strong />
        </div>
      </div>
      {!isFinal && (
        <p className="text-sm text-gray-600">This can still change until the organizer finalizes the bill.</p>
      )}
      <button
        type="button"
        className="text-sm font-medium text-blue-600"
        aria-expanded={details}
        onClick={() => setDetails((d) => !d)}
      >
        {details ? "Hide details ▴" : "See details ▾"}
      </button>
      {details && (
        <div className="space-y-4 rounded-[10px] bg-gray-50 p-3 text-sm">
          <div>
            <h3 className="mb-1.5 font-semibold">Items</h3>
            {itemsList}
          </div>
          {bill.charges.length > 0 && (
            <div>
              <h3 className="mb-1.5 font-semibold">Charges from the receipt</h3>
              {bill.charges.map((c) => (
                <Row key={c.adjustmentId} label={c.label} value={m(c.amount)} />
              ))}
            </div>
          )}
          <p className="text-gray-600">
            The {tipPercent}% tip is worked out on what you ordered. Taxes and service are split by what each
            person ordered, unless the organizer chose an equal split. The birthday dinner and the cake are split
            equally among everyone who isn&apos;t celebrating.
          </p>
        </div>
      )}
    </div>
  );
}
