"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { dualText } from "@/lib/dual";
import { formatMoney } from "@/lib/engine/money";
import { bpToPercent } from "@/lib/setup-schemas";
import { answerAssignment, answerShare, claim, markDone, proposeShare, withdrawShare } from "@/server/actions/guest";
import type { GuestView } from "@/server/guest-view";
import { BillExport } from "../bill/BillExport";
import { BillView } from "../bill/BillView";
import { Dual } from "../Dual";
import { Sheet } from "../Sheet";
import { useLiveRefresh } from "../useLiveRefresh";
import { ActionBar, Badge, Button, cx, inputClass, Notice } from "../ui";

type Line = GuestView["lines"][number];
type Share = GuestView["shares"][number];

const CATEGORY: Record<Line["category"], string> = {
  food: "Food",
  drink: "Drinks",
  shisha: "Shisha",
  dessert: "Dessert",
  other: "Other",
};

const key = () => crypto.randomUUID();

/** "$18.00 each", or "≈ $3.34 each" when the line total doesn't divide evenly. */
function eachPrice(l: Line, fmt: (n: bigint) => string) {
  const q = BigInt(l.quantity);
  if (l.origCurrency === "LBP") {
    // as printed on the receipt, with the dollars right next to it
    const lbp = BigInt(l.origLineTotalMinor) / q;
    const usd = BigInt(l.lineTotalMinor);
    return `${formatMoney(lbp, "LBP")} · ${usd % q === 0n ? "" : "≈ "}${formatMoney(usd / q, "USD")} each`;
  }
  const total = BigInt(l.lineTotalMinor);
  return `${total % q === 0n ? "" : "≈ "}${fmt(total / q)} each`;
}

function partCost(l: Line, units: number, people: number): bigint {
  return (BigInt(l.lineTotalMinor) * BigInt(units)) / BigInt(l.quantity) / BigInt(Math.max(people, 1));
}

export function GuestApp({ view }: { view: GuestView }) {
  const router = useRouter();
  const { offline } = useLiveRefresh(view.slug, view.version);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [optimistic, setOptimistic] = useState<Record<string, number>>({});
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<Line["category"] | "all">("all");
  const [shareLine, setShareLine] = useState<Line | null>(null);
  const [requestsOpen, setRequestsOpen] = useState(false);
  const [billOpen, setBillOpen] = useState(false);

  // Fresh server data replaces optimistic guesses.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset optimistic overlay when new server data arrives
    setOptimistic({});
  }, [view.version]);

  // Dollars with LBP right next to them (bills are always in USD).
  const fmt = useCallback(
    (n: bigint) => (view.outing.currency === "USD" ? dualText(n, view.rate) : formatMoney(n, view.outing.currency)),
    [view.outing.currency, view.rate],
  );
  const locked = view.outing.status !== "open" && view.outing.status !== "reopened";
  const me = view.me.id;
  const lineById = useMemo(() => new Map(view.lines.map((l) => [l.id, l])), [view.lines]);
  const lineNames = useMemo(() => Object.fromEntries(view.lines.map((l) => [l.id, l.name])), [view.lines]);

  const incoming = view.shares.filter((s) => s.status === "pending" && s.myResponse === "pending" && s.initiatorId !== me);
  const assigned = view.shares.filter((s) => s.status === "organizer_assigned" && s.myResponse === "assigned");
  const declinedMine = view.shares.filter((s) => s.status === "rejected" && s.initiatorId === me);
  const toAnswer = incoming.length + assigned.length;

  const categories = useMemo(() => [...new Set(view.lines.map((l) => l.category))], [view.lines]);
  const visible = view.lines.filter(
    (l) =>
      (category === "all" || l.category === category) &&
      l.name.toLowerCase().includes(search.trim().toLowerCase()),
  );

  function run(fn: () => Promise<{ ok: boolean; error?: string }>, onFail?: () => void) {
    setError(null);
    start(async () => {
      const res = await fn();
      if (!res.ok) {
        onFail?.();
        setError(res.error ?? "Something went wrong.");
      }
      router.refresh();
    });
  }

  function step(l: Line, delta: 1 | -1) {
    setOptimistic((o) => ({ ...o, [l.id]: (o[l.id] ?? 0) + delta }));
    run(
      () => claim(view.slug, l.id, delta, key()),
      () => setOptimistic((o) => ({ ...o, [l.id]: (o[l.id] ?? 0) - delta })),
    );
  }

  const bill = view.bill;

  return (
    <div className="flex-1 pb-28">
      {/* ------------------------------------------------ header */}
      <header className="sticky top-0 z-20 border-b border-gray-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex w-full max-w-md items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <p className="truncate font-semibold">🎂 {view.outing.title}</p>
            <p className="truncate text-sm text-gray-600">Hi {view.me.displayName.split(" ")[0]}</p>
          </div>
          <button
            type="button"
            onClick={() => setBillOpen(true)}
            className="shrink-0 rounded-full bg-navy-900 px-4 py-2 text-sm font-medium text-white"
          >
            {view.me.isBirthday ? (
              "🎂 My bill"
            ) : (
              <span className="flex items-center gap-2">
                <span>My bill{view.billIsFinal ? "" : " ≈"}</span>
                {bill ? <Dual stacked usd={bill.owes} rate={view.rate} className="[&_span]:text-white" /> : "—"}
              </span>
            )}
          </button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-md space-y-4 px-4 pt-4">
        {offline && <Notice tone="warning">You&apos;re offline. Numbers may be out of date.</Notice>}
        {locked ? (
          <Notice tone="success">
            {view.billIsFinal ? "The bill is final. " : "The organizer has locked the bill. "}
            <button type="button" className="font-medium underline" onClick={() => setBillOpen(true)}>
              See your {view.billIsFinal ? "final " : ""}bill
            </button>
          </Notice>
        ) : (
          <p className="text-gray-600">
            Tap <strong>+</strong> for what you had. Use <strong>Share</strong> for things you split with others.
          </p>
        )}

        {toAnswer > 0 && !locked && (
          <button
            type="button"
            onClick={() => setRequestsOpen(true)}
            className="flex w-full items-center justify-between rounded-[12px] bg-blue-600 px-4 py-3 text-left font-medium text-white"
          >
            <span>{toAnswer === 1 ? "1 request needs your answer" : `${toAnswer} requests need your answer`}</span>
            <span aria-hidden>›</span>
          </button>
        )}
        {declinedMine.map((s) => (
          <Notice key={s.id} tone="warning">
            {s.members.filter((m) => m.response === "declined").map((m) => m.name).join(", ")} said no to sharing{" "}
            {lineNames[s.lineId]}.{" "}
            <button type="button" className="font-medium underline" onClick={() => run(() => withdrawShare(view.slug, s.id, key()))}>
              Cancel the request
            </button>{" "}
            and send a corrected one.
          </Notice>
        ))}

        {view.lines.length > 6 && (
          <div className="space-y-2">
            <input
              aria-label="Search items"
              placeholder="🔍 Search items"
              className={inputClass}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              dir="auto"
            />
            {categories.length > 1 && (
              <div className="flex gap-2 overflow-x-auto pb-1">
                {(["all", ...categories] as const).map((c) => (
                  <button
                    type="button"
                    key={c}
                    aria-pressed={category === c}
                    onClick={() => setCategory(c)}
                    className={cx(
                      "h-9 shrink-0 rounded-full border px-3 text-sm",
                      category === c ? "border-navy-900 bg-navy-900 text-white" : "border-gray-200 bg-white",
                    )}
                  >
                    {c === "all" ? "All" : CATEGORY[c]}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ------------------------------------------------ items */}
        <ul className="space-y-3">
          {visible.map((l) => {
            const delta = optimistic[l.id] ?? 0;
            const mine = l.mySoloUnits + delta;
            const available = l.available - delta;
            const lineShares = view.shares.filter((s) => s.lineId === l.id);
            return (
              <li key={l.id} className="rounded-[12px] border border-gray-200 bg-white p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium" dir="auto">{l.name}</p>
                    <p className="text-sm text-gray-600">
                      <span className="money">{eachPrice(l, fmt)}</span> ·{" "}
                      <span aria-live="polite" className={cx(available === 0 && "text-warning")}>
                        {available === 0 ? "none left" : `${available} of ${l.quantity} left`}
                      </span>
                    </p>
                  </div>
                  {!locked && (
                    <div className="flex shrink-0 items-center gap-1" aria-label={`${l.name}: you have ${mine}`}>
                      <Button variant="secondary" className="h-11 w-11 px-0 text-xl" aria-label={`Remove one ${l.name}`} disabled={mine <= 0 || pending} onClick={() => step(l, -1)}>
                        −
                      </Button>
                      <span className="money w-7 text-center text-lg font-semibold">{mine}</span>
                      <Button className="h-11 w-11 px-0 text-xl" aria-label={`Add one ${l.name}`} disabled={available <= 0 || pending} onClick={() => step(l, 1)}>
                        +
                      </Button>
                    </div>
                  )}
                </div>
                {!locked && available > 0 && (
                  <button type="button" className="mt-2 text-sm font-medium text-blue-600" onClick={() => setShareLine(l)}>
                    Share with others…
                  </button>
                )}
                {lineShares.map((s) => (
                  <ShareStatus key={s.id} share={s} me={me} />
                ))}
              </li>
            );
          })}
        </ul>
        {visible.length === 0 && <p className="text-center text-gray-600">No items match.</p>}
        {error && <Notice tone="danger">{error}</Notice>}
      </main>

      {!locked && (
        <ActionBar>
          {view.me.done ? (
            <Button variant="secondary" className="flex-1" onClick={() => run(() => markDone(view.slug, false))}>
              ✓ Done · tap to keep editing
            </Button>
          ) : (
            <Button className="flex-1" onClick={() => run(() => markDone(view.slug, true))} disabled={pending}>
              {bill && BigInt(bill.grossConsumption) === 0n ? "I didn't order anything" : "I'm done ✓"}
            </Button>
          )}
        </ActionBar>
      )}

      {/* ------------------------------------------------ sheets */}
      <Sheet open={billOpen} onClose={() => setBillOpen(false)} title={view.billIsFinal ? "Your final bill" : "Your bill so far"}>
        {bill ? (
          <BillView
            bill={bill}
            currency={view.outing.currency}
            lineNames={bill.lineNames ?? lineNames}
            isFinal={view.billIsFinal}
            tipPercent={bpToPercent(view.outing.tipRateBp)}
            name={view.me.displayName}
            rate={view.rate}
          />
        ) : (
          <p className="text-gray-600">Your bill will appear here.</p>
        )}
        {bill && view.billIsFinal && !bill.isBirthday && (
          <div className="mt-4">
            <BillExport
              bill={bill}
              currency={view.outing.currency}
              title={view.outing.title}
              name={view.me.displayName}
              lineNames={bill.lineNames ?? lineNames}
              tipPercent={bpToPercent(view.outing.tipRateBp)}
              rate={view.rate}
            />
          </div>
        )}
        {!view.billIsFinal && (view.openItems.unclaimedUnits > 0 || view.openItems.pendingShares > 0) && (
          <p className="mt-3 text-sm text-gray-600">
            Still open: {view.openItems.unclaimedUnits} unclaimed item{view.openItems.unclaimedUnits === 1 ? "" : "s"}
            {view.openItems.pendingShares > 0 && `, ${view.openItems.pendingShares} shared item(s) waiting for answers`}.
          </p>
        )}
      </Sheet>

      <Sheet open={requestsOpen} onClose={() => setRequestsOpen(false)} title="Needs your answer">
        <div className="space-y-3">
          {incoming.map((s) => {
            const l = lineById.get(s.lineId);
            const from = s.members.find((m) => m.id === s.initiatorId)?.name ?? "Someone";
            const others = s.members.filter((m) => m.id !== me && m.id !== s.initiatorId).map((m) => m.name);
            return (
              <div key={s.id} className="rounded-[12px] border border-gray-200 p-4">
                <p>
                  <strong>{from}</strong> says you shared:
                </p>
                <p className="mt-1 font-medium" dir="auto">
                  {l?.name} × {s.units} {others.length > 0 && <span className="font-normal text-gray-600">with {others.join(", ")}</span>}
                </p>
                {l && (
                  <p className="text-sm text-gray-600">
                    Your part: about <span className="money">{fmt(partCost(l, s.units, s.members.length))}</span>
                  </p>
                )}
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <Button onClick={() => run(() => answerShare(view.slug, s.id, true, key()))} disabled={pending}>Yes, that&apos;s right</Button>
                  <Button variant="secondary" onClick={() => run(() => answerShare(view.slug, s.id, false, key()))} disabled={pending}>Not me</Button>
                </div>
              </div>
            );
          })}
          {assigned.map((s) => {
            const l = lineById.get(s.lineId);
            return (
              <div key={s.id} className="rounded-[12px] border border-gray-200 p-4">
                <p>The organizer put this on your bill:</p>
                <p className="mt-1 font-medium" dir="auto">
                  {l?.name} × {s.units}
                  {s.members.length > 1 && <span className="font-normal text-gray-600"> shared by {s.members.length}</span>}
                </p>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <Button onClick={() => run(() => answerAssignment(view.slug, s.id, true, key()))} disabled={pending}>That&apos;s right</Button>
                  <Button variant="secondary" onClick={() => run(() => answerAssignment(view.slug, s.id, false, key()))} disabled={pending}>Not mine</Button>
                </div>
              </div>
            );
          })}
          {toAnswer === 0 && <p className="text-gray-600">All answered. Thank you!</p>}
        </div>
      </Sheet>

      {shareLine && (
        <ShareSheet
          line={shareLine}
          people={view.people}
          fmt={fmt}
          onClose={() => setShareLine(null)}
          onSend={(units, memberIds) => {
            setShareLine(null);
            run(() => proposeShare(view.slug, { lineId: shareLine.id, units, memberIds, key: key() }));
          }}
        />
      )}
    </div>
  );
}

function ShareStatus({ share, me }: { share: Share; me: string }) {
  const others = share.members.filter((m) => m.id !== me);
  const waitingFor = share.members.filter((m) => m.response === "pending").map((m) => m.name);
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-[10px] bg-gray-50 px-3 py-2 text-sm">
      <span>
        ×{share.units} {share.source === "organizer" ? "assigned by organizer" : "shared"}
        {others.length > 0 && ` with ${others.map((m) => m.name.split(" ")[0]).join(", ")}`}
      </span>
      {share.status === "confirmed" && <Badge tone="success">✓ Confirmed</Badge>}
      {share.status === "pending" && <Badge tone="warning">⏳ Waiting for {waitingFor.map((n) => n.split(" ")[0]).join(", ")}</Badge>}
      {share.status === "rejected" && <Badge tone="danger">Declined</Badge>}
      {share.status === "organizer_assigned" && (
        <Badge tone={share.myResponse === "disputed" ? "danger" : "info"}>
          {share.myResponse === "disputed" ? "You said not yours" : share.myResponse === "acknowledged" ? "✓ You agreed" : "Organizer-assigned"}
        </Badge>
      )}
    </div>
  );
}

function ShareSheet({
  line,
  people,
  fmt,
  onClose,
  onSend,
}: {
  line: Line;
  people: GuestView["people"];
  fmt: (n: bigint) => string;
  onClose: () => void;
  onSend: (units: number, memberIds: string[]) => void;
}) {
  const [units, setUnits] = useState(1);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const total = picked.size + 1;
  const shown = people.filter((p) => p.name.toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <Sheet open onClose={onClose} title={`Share: ${line.name}`}>
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <span className="font-medium">How many?</span>
          <div className="flex items-center gap-1">
            <Button variant="secondary" className="h-11 w-11 px-0 text-xl" aria-label="Fewer" disabled={units <= 1} onClick={() => setUnits((u) => u - 1)}>−</Button>
            <span className="money w-8 text-center text-lg font-semibold">{units}</span>
            <Button variant="secondary" className="h-11 w-11 px-0 text-xl" aria-label="More" disabled={units >= line.available} onClick={() => setUnits((u) => u + 1)}>+</Button>
          </div>
        </div>
        <p className="-mt-3 text-sm text-gray-600">{line.available} available</p>

        <div className="space-y-2">
          <p className="font-medium">Who shared it with you?</p>
          {people.length > 8 && (
            <input aria-label="Find someone" placeholder="Find someone" className={inputClass} value={search} onChange={(e) => setSearch(e.target.value)} dir="auto" />
          )}
          <ul className="max-h-64 space-y-1 overflow-y-auto">
            {shown.map((p) => (
              <li key={p.id}>
                <label className="flex min-h-12 items-center gap-3 rounded-[10px] px-2 hover:bg-gray-50">
                  <input
                    type="checkbox"
                    className="size-5"
                    checked={picked.has(p.id)}
                    onChange={(e) =>
                      setPicked((s) => {
                        const next = new Set(s);
                        if (e.target.checked) next.add(p.id);
                        else next.delete(p.id);
                        return next;
                      })
                    }
                  />
                  <span dir="auto">{p.isBirthday && "🎂 "}{p.name}</span>
                </label>
              </li>
            ))}
          </ul>
        </div>

        <div className="rounded-[10px] bg-gray-50 px-4 py-3">
          {picked.size === 0 ? (
            <p className="text-gray-600">Pick at least one person.</p>
          ) : (
            <p>
              {total} people · about <strong className="money">{fmt(partCost(line, units, total))}</strong> each
            </p>
          )}
        </div>
        <Button className="w-full" disabled={picked.size === 0} onClick={() => onSend(units, [...picked])}>
          Send for confirmation
        </Button>
        <p className="text-center text-sm text-gray-600">Each person must say yes before it counts.</p>
      </div>
    </Sheet>
  );
}
