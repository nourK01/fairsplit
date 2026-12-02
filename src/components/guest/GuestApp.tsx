"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { dualText, lbpFor } from "@/lib/dual";
import { formatMoney } from "@/lib/engine/money";
import { guessCategory, itemName } from "@/lib/names";
import { bpToPercent } from "@/lib/setup-schemas";
import { answerAssignment, answerShare, claim, markDone, proposeShare, withdrawShare } from "@/server/actions/guest";
import type { GuestView } from "@/server/guest-view";
import { BillExport } from "../bill/BillExport";
import { BillView } from "../bill/BillView";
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

const ICON: Record<Line["category"], string> = { food: "🍽️", drink: "🥤", shisha: "💨", dessert: "🍰", other: "🧾" };

function iconFor(l: Line): string {
  const c = l.category === "food" ? guessCategory(l.name) : l.category;
  if (c === "drink" && /\b(coffee|latte|espresso|americano|cappuccino|mocha|macchiato|tea|nescaf[eé])\b|قهوة|شاي/i.test(l.name)) return "☕";
  return ICON[c];
}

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
  const first = view.me.displayName.split(" ")[0];
  const lbpOwed = bill && view.outing.currency === "USD" && BigInt(bill.owes) !== 0n ? lbpFor(BigInt(bill.owes), view.rate) : null;

  /** "I'm done": save it, then show the bill right away. */
  function finish() {
    setError(null);
    start(async () => {
      const res = await markDone(view.slug, true);
      if (!res.ok) return setError(res.error);
      setBillOpen(true);
      window.scrollTo({ top: 0, behavior: "smooth" });
      router.refresh();
    });
  }

  return (
    <div className="flex-1 pb-28">
      {/* ------------------------------------------------ header */}
      <header className="sticky top-0 z-20 border-b border-gray-200 bg-white/95 backdrop-blur">
        <div className="mx-auto w-full max-w-md px-4 py-3">
          <p className="truncate text-lg font-semibold">🎂 {view.outing.title}</p>
          <p className="truncate text-sm text-gray-600">
            Hi {first}
            {view.outing.placeName && ` · ${view.outing.placeName}`}
          </p>
        </div>
      </header>

      <main className="mx-auto w-full max-w-md space-y-4 px-4 pt-4">
        {offline && <Notice tone="warning">You&apos;re offline. Numbers may be out of date.</Notice>}

        {/* ---- the big "here's what you owe" card once you're done or the bill is final */}
        {(view.me.done || locked) && bill && (
          <section className="rounded-[16px] bg-navy-900 p-5 text-white" aria-label="Your bill">
            <p className="text-sm font-medium text-white/80">
              {view.me.isBirthday
                ? "🎂 It's your birthday"
                : view.billIsFinal
                  ? "✓ Your final bill is ready"
                  : locked
                    ? "The organizer is finishing the bill"
                    : `✓ You're all set, ${first}`}
            </p>
            {view.me.isBirthday ? (
              <p className="mt-2 text-2xl font-bold">You don&apos;t pay anything tonight</p>
            ) : (
              <div className="money mt-2">
                <p className="text-sm text-white/80">{view.billIsFinal ? "You owe" : "You owe about"}</p>
                <p className="text-4xl font-bold tracking-tight">{formatMoney(BigInt(bill.owes), "USD")}</p>
                {lbpOwed !== null && <p className="text-white/80">≈ {formatMoney(lbpOwed, "LBP")}</p>}
              </div>
            )}
            <Button variant="secondary" className="mt-4 w-full border-0" onClick={() => setBillOpen(true)}>
              {view.billIsFinal ? "See my final bill" : "See my bill"}
            </Button>
            {!view.billIsFinal && !locked && (
              <p className="mt-3 text-center text-xs text-white/70">It may change a little until the organizer finalizes it.</p>
            )}
          </section>
        )}

        {!locked && !view.me.done && (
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
              <li
                key={l.id}
                className={cx(
                  "rounded-[14px] border bg-white p-4 transition-colors",
                  mine > 0 ? "border-navy-900 bg-blue-50/60 ring-1 ring-navy-900" : "border-gray-200",
                )}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 gap-3">
                    <span aria-hidden className="mt-0.5 grid size-10 shrink-0 place-items-center rounded-full bg-gray-50 text-xl">
                      {iconFor(l)}
                    </span>
                    <div className="min-w-0">
                      <p className="font-semibold leading-snug" dir="auto">{itemName(l.name)}</p>
                      <p className="money mt-0.5 text-sm text-navy-700">{eachPrice(l, fmt)}</p>
                      <p aria-live="polite" className={cx("text-xs", available === 0 ? "text-warning" : "text-gray-600")}>
                        {mine > 0 && <span className="font-semibold text-navy-900">You: {mine} · </span>}
                        {available === 0 ? "none left" : `${available} of ${l.quantity} left`}
                      </p>
                    </div>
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

      {/* ---- bottom bar: the bill is always one tap away */}
      {locked ? (
        <ActionBar>
          <Button className="flex-1" onClick={() => setBillOpen(true)}>
            {view.billIsFinal ? "See my final bill" : "See my bill"}
          </Button>
        </ActionBar>
      ) : view.me.done ? (
        <ActionBar>
          <Button variant="secondary" onClick={() => run(() => markDone(view.slug, false))} disabled={pending}>
            Edit items
          </Button>
          <Button className="flex-1" onClick={() => setBillOpen(true)}>
            {view.me.isBirthday ? "🎂 See my bill" : <>See my bill · <span className="money">{formatMoney(BigInt(bill?.owes ?? "0"), "USD")}</span></>}
          </Button>
        </ActionBar>
      ) : (
        <ActionBar>
          <button
            type="button"
            onClick={() => setBillOpen(true)}
            className="flex min-w-24 flex-col items-start justify-center rounded-[10px] border border-gray-200 px-3 text-left leading-tight"
            aria-label="See my bill so far"
          >
            <span className="text-xs text-gray-600">My bill</span>
            <span className="money font-semibold">
              {view.me.isBirthday ? "🎂 $0" : `≈ ${formatMoney(BigInt(bill?.owes ?? "0"), "USD")}`}
            </span>
          </button>
          <Button className="flex-1" onClick={finish} disabled={pending}>
            {bill && BigInt(bill.grossConsumption) === 0n ? "I didn't order anything" : "I'm done ✓"}
          </Button>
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
