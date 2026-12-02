"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { dualText } from "@/lib/dual";
import { type Currency, formatMoney } from "@/lib/engine/money";
import { itemName } from "@/lib/names";
import { finalize } from "@/server/actions/organizer";
import type { DashboardIssue } from "@/server/dashboard-data";
import type { BillData } from "@/server/state";
import { ActionBar, Button, Card, Notice, PageShell, StepTitle } from "../ui";

function describe(issue: DashboardIssue): string {
  const i = "lineName" in issue ? { ...issue, lineName: itemName(issue.lineName) } : issue;
  switch (i.kind) {
    case "unclaimed": return `${i.units} ${i.lineName} still unclaimed.`;
    case "pending_share": return i.declinedBy.length ? `${i.declinedBy.join(", ")} declined the shared ${i.lineName}.` : `${i.waitingFor.join(", ")} hasn't confirmed the shared ${i.lineName}.`;
    case "disputed": return `${i.who.join(", ")} disputed the ${i.lineName} you assigned.`;
    case "engine": return i.message;
    case "not_joined": return `${i.name} never opened the link and has no items. They'll pay a share of the birthday dinner and cake. Mark them "didn't come" if they weren't there.`;
    case "unacknowledged": return `${i.who.join(", ")} hasn't confirmed the ${i.lineName} you assigned.`;
    case "access": return `${i.name} is waiting to be let back in.`;
  }
}

export function FinalizeReview({
  outingId,
  version,
  currency,
  blocking,
  warnings,
  totals,
  people,
  rate,
}: {
  outingId: string;
  version: number;
  currency: Currency;
  blocking: DashboardIssue[];
  warnings: DashboardIssue[];
  totals: { restaurantTotal: string; tipTotal: string; cakeTotal: string; roundingSurplus: string; expectedTotal: string; obligationsTotal: string; tipPercent: number };
  people: { id: string; name: string; bill: BillData; previous: string | null; paid: string }[];
  rate: string | null;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState(warnings.length === 0);
  const fmt = (s: string) => (currency === "USD" ? dualText(BigInt(s), rate) : formatMoney(BigInt(s), currency));
  const ready = blocking.length === 0;
  const reconciled = totals.expectedTotal === totals.obligationsTotal;

  function go() {
    setError(null);
    start(async () => {
      const res = await finalize(outingId, version);
      if (!res.ok) {
        setError(res.error);
        if (res.code === "STALE") router.refresh();
        return;
      }
      router.push(`/o/${outingId}`);
      router.refresh();
    });
  }

  return (
    <PageShell>
      <StepTitle eyebrow="Organizer" title="Review & finalize" intro="Once finalized, items lock and everyone sees their final bill." />
      <div className="space-y-4">
        {!ready && (
          <Notice tone="warning">
            <p className="mb-2 font-medium">Fix these first:</p>
            <ul className="space-y-1">{blocking.map((i, k) => <li key={k}>• {describe(i)}</li>)}</ul>
            <Link href={`/o/${outingId}`} className="mt-2 inline-block font-medium underline">Back to the dashboard</Link>
          </Notice>
        )}

        <Card className="space-y-1.5">
          <h2 className="mb-1 font-semibold">Where the money comes from</h2>
          <Row label="Restaurant receipt" value={fmt(totals.restaurantTotal)} />
          <Row label={`Tip (${totals.tipPercent}%)`} value={fmt(totals.tipTotal)} />
          {totals.cakeTotal !== "0" && <Row label="Cake" value={fmt(totals.cakeTotal)} />}
          {totals.roundingSurplus !== "0" && <Row label="Rounding (added to tip)" value={fmt(totals.roundingSurplus)} />}
          <div className="border-t border-gray-200 pt-1.5">
            <Row label="To collect" value={fmt(totals.expectedTotal)} strong />
            <Row label="Sum of everyone's bills" value={fmt(totals.obligationsTotal)} />
          </div>
          {ready && (reconciled ? (
            <p className="text-sm text-success">✓ Adds up exactly, to the cent.</p>
          ) : (
            <p className="text-sm text-danger">These don&apos;t match. Don&apos;t finalize yet.</p>
          ))}
        </Card>

        <Card className="divide-y divide-gray-200 p-0">
          {people.map((p) => (
            <div key={p.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <span className="min-w-0 truncate" dir="auto">{p.bill.isBirthday && "🎂 "}{p.name}</span>
              <span className="money shrink-0 text-right">
                {p.bill.isBirthday ? <span className="text-gray-600">pays nothing</span> : fmt(p.bill.owes)}
                {p.previous !== null && p.previous !== p.bill.owes && (
                  <span className="block text-xs text-warning">
                    was {fmt(p.previous)}
                    {p.paid !== "0" && ` · already paid ${fmt(p.paid)}`}
                  </span>
                )}
              </span>
            </div>
          ))}
        </Card>

        {warnings.length > 0 && (
          <Card className="space-y-2">
            <h2 className="font-semibold">Please check</h2>
            <ul className="space-y-1 text-sm">{warnings.map((w, k) => <li key={k}>• {describe(w)}</li>)}</ul>
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-0.5 size-5" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
              I&apos;ve checked these and the list of people is right.
            </label>
          </Card>
        )}

        {error && <Notice tone="danger">{error}</Notice>}
      </div>
      <ActionBar>
        <Button variant="secondary" onClick={() => router.push(`/o/${outingId}`)}>Back</Button>
        <Button className="flex-1" disabled={!ready || !checked || !reconciled || pending} onClick={go}>
          {pending ? "Finalizing…" : "Finalize the bill"}
        </Button>
      </ActionBar>
    </PageShell>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-4 ${strong ? "font-semibold" : ""}`}>
      <span>{label}</span>
      <span className="money">{value}</span>
    </div>
  );
}
