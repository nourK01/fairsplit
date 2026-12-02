"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState, useTransition } from "react";
import { dualText } from "@/lib/dual";
import { formatMoney, toDecimalString } from "@/lib/engine/money";
import { itemName } from "@/lib/names";
import {
  addPerson,
  assignItem,
  recordPayment,
  releaseAllocation,
  reopen,
  resolveAccess,
  setFlags,
  voidPayment,
} from "@/server/actions/organizer";
import { newOrganizerLink } from "@/server/actions/setup";
import type { Dashboard, DashboardIssue, PersonRow } from "@/server/dashboard-data";
import { CopyButton } from "../CopyButton";
import { Dual } from "../Dual";
import { Sheet } from "../Sheet";
import { useLiveRefresh } from "../useLiveRefresh";
import { Badge, Button, Card, cx, Field, inputClass, Notice } from "../ui";

type Tab = "issues" | "people" | "items" | "payments";

export function DashboardApp({ data, guestLink }: { data: Dashboard; guestLink: string }) {
  const router = useRouter();
  const { offline } = useLiveRefresh(data.outing.slug, data.outing.version);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const isFinal = data.outing.status === "finalized";
  const isOpen = data.outing.status === "open" || data.outing.status === "reopened";
  const [tab, setTab] = useState<Tab>(isFinal ? "payments" : "issues");
  const [assignFor, setAssignFor] = useState<{ lineId?: string; personId?: string } | null>(null);
  const [releaseId, setReleaseId] = useState<string | null>(null);
  const [personSheet, setPersonSheet] = useState<PersonRow | null>(null);
  const [paymentFor, setPaymentFor] = useState<PersonRow | null>(null);
  const [reopenOpen, setReopenOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [organizerLink, setOrganizerLink] = useState<string | null>(null);

  const rate = data.outing.rate?.rate ?? null;
  // Dollars with LBP right next to them.
  const fmt = useCallback(
    (s: string | bigint) => {
      const v = typeof s === "bigint" ? s : BigInt(s);
      return data.outing.currency === "USD" ? dualText(v, rate) : formatMoney(v, data.outing.currency);
    },
    [data.outing.currency, rate],
  );
  const blocking = data.issues.filter((i) => i.blocking);
  const attending = data.people.filter((p) => p.attended);

  function run(fn: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) {
    setError(null);
    start(async () => {
      const res = await fn();
      if (!res.ok) setError(res.error ?? "Something went wrong.");
      else after?.();
      router.refresh();
    });
  }

  // ---- payments summary
  const money = useMemo(() => {
    let expected = 0n;
    let collected = 0n;
    for (const p of data.people) {
      if (p.final) expected += BigInt(p.final);
      collected += BigInt(p.paid);
    }
    return { expected, collected, outstanding: expected - collected };
  }, [data.people]);

  return (
    <main className="mx-auto w-full max-w-md flex-1 px-4 pb-24 pt-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-blue-600">Organizer</p>
          <h1 className="truncate text-2xl font-semibold">{data.outing.title}</h1>
        </div>
        <Badge tone={isFinal ? "success" : isOpen ? "info" : "warning"}>
          {isFinal ? `Final${data.outing.revision > 1 ? ` · rev ${data.outing.revision}` : ""}` : data.outing.status === "reopened" ? "Reopened" : "Open"}
        </Badge>
      </div>

      {offline && <div className="mt-3"><Notice tone="warning">You&apos;re offline. Numbers may be out of date.</Notice></div>}

      {/* ------------------------------------------------ status card */}
      <Card className="mt-4 space-y-3">
        {isOpen && (
          <>
            <div className="flex items-center justify-between gap-3">
              <p className="font-medium">
                {blocking.length === 0 ? "✓ Ready to finalize" : `${blocking.length} thing${blocking.length === 1 ? "" : "s"} left before finalizing`}
              </p>
              <Link
                href={`/o/${data.outing.id}/finalize`}
                className={cx(
                  "inline-flex h-11 items-center rounded-[10px] px-4 text-sm font-medium",
                  blocking.length === 0 ? "bg-navy-900 text-white" : "border border-gray-200 text-navy-900",
                )}
              >
                Review & finalize
              </Link>
            </div>
            <p className="text-sm text-gray-600">
              Joined {attending.filter((p) => p.joined).length}/{attending.length} · Done {attending.filter((p) => p.progress === "done").length} ·
              Claimed <span className="money">{fmt(data.totals.claimedOfReceipt)}</span> of <span className="money">{fmt(data.totals.receiptTotal)}</span>
            </p>
          </>
        )}
        {isFinal && (
          <div className="grid grid-cols-3 gap-2 text-center">
            <Stat label="Expected" value={<Dual stacked usd={money.expected} rate={rate} />} />
            <Stat label="Collected" value={<Dual stacked usd={money.collected} rate={rate} />} />
            <Stat label="Outstanding" value={<Dual stacked usd={money.outstanding} rate={rate} />} tone={money.outstanding === 0n ? "success" : undefined} />
          </div>
        )}
        <details className="text-sm">
          <summary className="cursor-pointer font-medium text-blue-600">Guest link</summary>
          <p className="mt-2 break-all rounded-[10px] bg-gray-50 px-3 py-2">{guestLink}</p>
          <div className="mt-2"><CopyButton text={guestLink} label="Copy link" /></div>
        </details>
        <details className="text-sm">
          <summary className="cursor-pointer font-medium text-blue-600">Organizer link for another phone</summary>
          <p className="mt-2 text-gray-600">
            Makes a new private organizer link. The old one stops working. Keep it to yourself; it opens this dashboard.
          </p>
          {organizerLink ? (
            <>
              <p className="mt-2 break-all rounded-[10px] bg-gray-50 px-3 py-2">{organizerLink}</p>
              <div className="mt-2"><CopyButton text={organizerLink} label="Copy organizer link" /></div>
            </>
          ) : (
            <Button
              variant="secondary"
              className="mt-2"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const res = await newOrganizerLink(data.outing.id);
                  if (res.ok) setOrganizerLink(res.organizerLink);
                  else setError(res.error);
                })
              }
            >
              Make a new organizer link
            </Button>
          )}
        </details>
      </Card>

      {data.outing.status === "reopened" && data.final && (
        <div className="mt-3"><Notice tone="warning">Reopened for changes{data.final.reopenReason ? `: “${data.final.reopenReason}”` : ""}. Payments already recorded are kept. Finalize again when done.</Notice></div>
      )}

      {/* ------------------------------------------------ tabs */}
      <div role="tablist" className="mt-5 grid grid-cols-4 gap-1 rounded-[12px] bg-gray-50 p-1 text-sm">
        {(["issues", "people", "items", "payments"] as Tab[]).map((t) => (
          <button
            key={t}
            role="tab"
            type="button"
            aria-selected={tab === t}
            disabled={t === "payments" && !data.final}
            onClick={() => setTab(t)}
            className={cx("h-10 rounded-[10px] font-medium capitalize disabled:opacity-40", tab === t ? "bg-white shadow-sm" : "text-gray-600")}
          >
            {t === "issues" && blocking.length > 0 ? `Issues (${data.issues.length})` : t}
          </button>
        ))}
      </div>

      {error && <div className="mt-3"><Notice tone="danger">{error}</Notice></div>}

      <section className="mt-4 space-y-3">
        {tab === "issues" && (
          <>
            {data.issues.length === 0 && <Notice tone="success">Nothing needs your attention.</Notice>}
            {data.issues.map((i, idx) => (
              <IssueCard
                key={idx}
                issue={i}
                disabled={pending || !isOpen}
                onAssign={(lineId) => setAssignFor({ lineId })}
                onRelease={(id) => setReleaseId(id)}
                onAccess={(id, ok) => run(() => resolveAccess(data.outing.id, id, ok))}
                onAbsent={(pid) => {
                  const p = data.people.find((x) => x.id === pid)!;
                  run(() => setFlags(data.outing.id, pid, { attended: false, isBirthday: p.isBirthday, isContributor: p.isContributor }));
                }}
                onAssignFor={(pid) => setAssignFor({ personId: pid })}
              />
            ))}
          </>
        )}

        {tab === "people" && (
          <>
            {data.people.map((p) => {
              const amount = p.final ?? p.estimate?.owes ?? null;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPersonSheet(p)}
                  className={cx("flex w-full items-center justify-between gap-3 rounded-[12px] border border-gray-200 bg-white px-4 py-3 text-left", !p.attended && "opacity-50")}
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium" dir="auto">{p.isBirthday && "🎂 "}{p.name}</span>
                    <span className="text-sm text-gray-600">
                      {!p.attended ? "Didn't come" : p.progress === "done" ? "✓ Done" : p.joined ? "Picking items" : "Not joined"}
                      {!p.isBirthday && !p.isContributor && p.attended && " · not covering birthday"}
                    </span>
                  </span>
                  <span className="money shrink-0 font-medium">
                    {p.isBirthday ? "—" : amount ? `${p.final ? "" : "≈ "}${fmt(amount)}` : "—"}
                  </span>
                </button>
              );
            })}
            {isOpen && <Button variant="secondary" className="w-full" onClick={() => setAddOpen(true)}>+ Add a person</Button>}
          </>
        )}

        {tab === "items" &&
          data.lines.filter((l) => !l.isCake).map((l) => (
            <Card key={l.id} className="space-y-2">
              <div className="flex items-baseline justify-between gap-3">
                <p className="font-medium" dir="auto">{itemName(l.name)} × {l.quantity}</p>
                <span className="money text-sm text-gray-600">{fmt(l.lineTotalMinor)}</span>
              </div>
              {l.allocations.map((a) => (
                <div key={a.id} className="flex items-center justify-between gap-2 rounded-[10px] bg-gray-50 px-3 py-2 text-sm">
                  <span className="min-w-0">
                    ×{a.units} {a.members.map((m) => m.name.split(" ")[0]).join(", ")}{" "}
                    <span className="text-gray-600">
                      {a.status === "pending" ? "· waiting" : a.status === "rejected" ? "· declined" : a.source === "organizer" ? "· assigned by you" : ""}
                    </span>
                  </span>
                  {isOpen && (
                    <button type="button" className="shrink-0 font-medium text-blue-600" onClick={() => setReleaseId(a.id)}>
                      Remove
                    </button>
                  )}
                </div>
              ))}
              {l.unclaimed > 0 && (
                <div className="flex items-center justify-between">
                  <span className="text-sm text-warning">{l.unclaimed} unclaimed</span>
                  {isOpen && l.available > 0 && (
                    <Button variant="ghost" className="h-10 px-2 text-sm" onClick={() => setAssignFor({ lineId: l.id })}>
                      Assign
                    </Button>
                  )}
                </div>
              )}
            </Card>
          ))}

        {tab === "payments" && data.final && (
          <>
            {data.people
              .filter((p) => p.final !== null && BigInt(p.final) > 0n)
              .map((p) => {
                const owed = BigInt(p.final!);
                const paid = BigInt(p.paid);
                const balance = owed - paid;
                const status = paid === 0n ? "Unpaid" : balance > 0n ? "Partly paid" : balance === 0n ? "Paid" : "Overpaid";
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setPaymentFor(p)}
                    className="flex w-full items-center justify-between gap-3 rounded-[12px] border border-gray-200 bg-white px-4 py-3 text-left"
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-medium" dir="auto">{p.name}</span>
                      <span className="text-sm text-gray-600">
                        Owes <span className="money">{fmt(owed)}</span>
                        {p.previousFinal && p.previousFinal !== p.final && (
                          <> (was <span className="money">{fmt(p.previousFinal)}</span>)</>
                        )}
                        {paid > 0n && <> · paid <span className="money">{fmt(paid)}</span></>}
                      </span>
                    </span>
                    <Badge tone={status === "Paid" ? "success" : status === "Overpaid" ? "danger" : status === "Partly paid" ? "warning" : "info"}>
                      {status === "Overpaid" ? `Refund ${fmt(-balance)}` : status}
                    </Badge>
                  </button>
                );
              })}
            {isFinal && (
              <Button variant="secondary" className="w-full" onClick={() => setReopenOpen(true)}>
                Reopen to correct the bill
              </Button>
            )}
          </>
        )}
      </section>

      {/* ------------------------------------------------ sheets */}
      {assignFor && (
        <AssignSheet
          data={data}
          initialLineId={assignFor.lineId}
          initialPersonId={assignFor.personId}
          onClose={() => setAssignFor(null)}
          onSubmit={(lineId, units, memberIds) => run(() => assignItem(data.outing.id, { lineId, units, memberIds }), () => setAssignFor(null))}
          fmt={fmt}
        />
      )}
      {releaseId && (
        <ReasonSheet
          title="Remove this from the bill?"
          intro="The units go back to unclaimed. Everyone involved will see the change."
          confirm="Remove"
          onClose={() => setReleaseId(null)}
          onSubmit={(reason) => run(() => releaseAllocation(data.outing.id, releaseId, reason), () => setReleaseId(null))}
        />
      )}
      {reopenOpen && (
        <ReasonSheet
          title="Reopen the bill?"
          intro="Guests can change their items again. The current final amounts and all payments are kept, and you'll finalize again afterwards."
          confirm="Reopen"
          onClose={() => setReopenOpen(false)}
          onSubmit={(reason) => run(() => reopen(data.outing.id, reason), () => { setReopenOpen(false); setTab("issues"); })}
        />
      )}
      {personSheet && (
        <PersonSheet
          person={personSheet}
          editable={isOpen}
          fmt={fmt}
          onClose={() => setPersonSheet(null)}
          onSave={(flags) => run(() => setFlags(data.outing.id, personSheet.id, flags), () => setPersonSheet(null))}
          onAssign={() => { setAssignFor({ personId: personSheet.id }); setPersonSheet(null); }}
        />
      )}
      {addOpen && (
        <AddPersonSheet onClose={() => setAddOpen(false)} onSubmit={(input) => run(() => addPerson(data.outing.id, input), () => setAddOpen(false))} />
      )}
      {paymentFor && (
        <PaymentSheet
          person={paymentFor}
          data={data}
          fmt={fmt}
          onClose={() => setPaymentFor(null)}
          onRecord={(input) => run(() => recordPayment(data.outing.id, { participantId: paymentFor.id, ...input }), () => setPaymentFor(null))}
          onVoid={(id, reason) => run(() => voidPayment(data.outing.id, id, reason))}
        />
      )}
    </main>
  );
}

function Stat({ label, value, tone }: { label: string; value: React.ReactNode; tone?: "success" }) {
  return (
    <div className="rounded-[10px] bg-gray-50 px-2 py-2">
      <p className="text-xs text-gray-600">{label}</p>
      <p className={cx("money font-semibold", tone === "success" && "text-success")}>{value}</p>
    </div>
  );
}

function IssueCard({
  issue,
  disabled,
  onAssign,
  onRelease,
  onAccess,
  onAbsent,
  onAssignFor,
}: {
  issue: DashboardIssue;
  disabled: boolean;
  onAssign: (lineId: string) => void;
  onRelease: (allocationId: string) => void;
  onAccess: (requestId: string, approve: boolean) => void;
  onAbsent: (participantId: string) => void;
  onAssignFor: (participantId: string) => void;
}) {
  const box = (tone: "warning" | "info" | "danger", text: React.ReactNode, actions?: React.ReactNode) => (
    <div className={cx("rounded-[12px] border px-4 py-3", tone === "danger" ? "border-danger/30 bg-danger-bg" : tone === "warning" ? "border-warning/30 bg-warning-bg" : "border-gray-200 bg-white")}>
      <p className="text-sm">{text}</p>
      {actions && <div className="mt-2 flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
  const small = "h-10 px-3 text-sm";
  switch (issue.kind) {
    case "unclaimed":
      return box("warning", <><strong>{issue.units} {issue.lineName}</strong> still unclaimed.</>,
        issue.available > 0 && <Button className={small} disabled={disabled} onClick={() => onAssign(issue.lineId)}>Assign</Button>);
    case "pending_share":
      return box("warning",
        issue.declinedBy.length
          ? <><strong>{issue.declinedBy.join(", ")}</strong> declined the shared {issue.lineName}.</>
          : <><strong>{issue.waitingFor.join(", ")}</strong> hasn&apos;t confirmed the shared {issue.lineName}.</>,
        <Button variant="secondary" className={small} disabled={disabled} onClick={() => onRelease(issue.allocationId)}>Remove request</Button>);
    case "disputed":
      return box("danger", <><strong>{issue.who.join(", ")}</strong> said the {issue.lineName} you assigned isn&apos;t theirs.</>,
        <Button variant="secondary" className={small} disabled={disabled} onClick={() => onRelease(issue.allocationId)}>Remove assignment</Button>);
    case "engine":
      return box("danger", issue.message);
    case "access":
      return box("info", <><strong>{issue.name}</strong> is asking to get back in on a new phone.</>,
        <>
          <Button className={small} disabled={disabled} onClick={() => onAccess(issue.requestId, true)}>Let them in</Button>
          <Button variant="secondary" className={small} disabled={disabled} onClick={() => onAccess(issue.requestId, false)}>Deny</Button>
        </>);
    case "not_joined":
      return box("info", <><strong>{issue.name}</strong> hasn&apos;t opened the link yet.</>,
        <>
          <Button variant="secondary" className={small} disabled={disabled} onClick={() => onAssignFor(issue.participantId)}>Add their items</Button>
          <Button variant="ghost" className={small} disabled={disabled} onClick={() => onAbsent(issue.participantId)}>Didn&apos;t come</Button>
        </>);
    case "unacknowledged":
      return box("info", <>You assigned {issue.lineName} to <strong>{issue.who.join(", ")}</strong>. They haven&apos;t confirmed yet.</>);
  }
}

function AssignSheet({
  data,
  initialLineId,
  initialPersonId,
  onClose,
  onSubmit,
  fmt,
}: {
  data: Dashboard;
  initialLineId?: string;
  initialPersonId?: string;
  onClose: () => void;
  onSubmit: (lineId: string, units: number, memberIds: string[]) => void;
  fmt: (s: string) => string;
}) {
  const lines = data.lines.filter((l) => !l.isCake && l.available > 0);
  const [lineId, setLineId] = useState(initialLineId ?? lines[0]?.id ?? "");
  const [units, setUnits] = useState(1);
  const [members, setMembers] = useState<Set<string>>(new Set(initialPersonId ? [initialPersonId] : []));
  const line = data.lines.find((l) => l.id === lineId);
  return (
    <Sheet open onClose={onClose} title="Assign an item">
      <div className="space-y-4">
        <Notice>It shows as “assigned by organizer” and each person can confirm or dispute it.</Notice>
        <Field label="Item" htmlFor="assign-line">
          <select id="assign-line" className={inputClass} value={lineId} onChange={(e) => { setLineId(e.target.value); setUnits(1); }}>
            {lines.map((l) => (
              <option key={l.id} value={l.id}>{l.name} ({l.available} left · {fmt(l.lineTotalMinor)})</option>
            ))}
          </select>
        </Field>
        {line && (
          <div className="flex items-center justify-between">
            <span className="font-medium">How many?</span>
            <div className="flex items-center gap-1">
              <Button variant="secondary" className="h-11 w-11 px-0" disabled={units <= 1} onClick={() => setUnits((u) => u - 1)} aria-label="Fewer">−</Button>
              <span className="money w-8 text-center font-semibold">{units}</span>
              <Button variant="secondary" className="h-11 w-11 px-0" disabled={units >= line.available} onClick={() => setUnits((u) => u + 1)} aria-label="More">+</Button>
            </div>
          </div>
        )}
        <div className="space-y-1">
          <p className="font-medium">Who had it? <span className="font-normal text-gray-600">(several = split equally)</span></p>
          {data.people.filter((p) => p.attended).map((p) => (
            <label key={p.id} className="flex min-h-12 items-center gap-3 rounded-[10px] px-2 hover:bg-gray-50">
              <input
                type="checkbox"
                className="size-5"
                checked={members.has(p.id)}
                onChange={(e) => setMembers((s) => { const n = new Set(s); if (e.target.checked) n.add(p.id); else n.delete(p.id); return n; })}
              />
              <span dir="auto">{p.isBirthday && "🎂 "}{p.name}</span>
            </label>
          ))}
          <button
            type="button"
            className="text-sm font-medium text-blue-600"
            onClick={() => setMembers(new Set(data.people.filter((p) => p.attended).map((p) => p.id)))}
          >
            Split among everyone present
          </button>
        </div>
        <Button className="w-full" disabled={!line || members.size === 0} onClick={() => onSubmit(lineId, units, [...members])}>
          Assign
        </Button>
      </div>
    </Sheet>
  );
}

function ReasonSheet({ title, intro, confirm, onClose, onSubmit }: { title: string; intro: string; confirm: string; onClose: () => void; onSubmit: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  return (
    <Sheet open onClose={onClose} title={title}>
      <div className="space-y-4">
        <p className="text-gray-600">{intro}</p>
        <Field label="Reason (kept in the history)" htmlFor="reason">
          <input id="reason" className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Maya says she didn't have it" />
        </Field>
        <Button className="w-full" disabled={reason.trim().length < 3} onClick={() => onSubmit(reason)}>{confirm}</Button>
      </div>
    </Sheet>
  );
}

function PersonSheet({
  person,
  editable,
  fmt,
  onClose,
  onSave,
  onAssign,
}: {
  person: PersonRow;
  editable: boolean;
  fmt: (s: string) => string;
  onClose: () => void;
  onSave: (flags: { attended: boolean; isBirthday: boolean; isContributor: boolean }) => void;
  onAssign: () => void;
}) {
  const [attended, setAttended] = useState(person.attended);
  const [birthday, setBirthday] = useState(person.isBirthday);
  const [contributor, setContributor] = useState(person.isContributor);
  const e = person.estimate;
  return (
    <Sheet open onClose={onClose} title={person.name}>
      <div className="space-y-4">
        {e && !person.isBirthday && (
          <Card className="space-y-1 text-sm">
            <Line label="Items" value={fmt(e.grossConsumption)} />
            <Line label="Taxes, service & tip" value={fmt((BigInt(e.chargesTotal) + BigInt(e.tip) + BigInt(e.discount)).toString())} />
            <Line label="Birthday + cake share" value={fmt((BigInt(e.birthdayShare) + BigInt(e.cakeShare)).toString())} />
            <Line label={person.final ? "Final" : "Estimate"} value={fmt(person.final ?? e.owes)} strong />
          </Card>
        )}
        {editable && (
          <>
            <Toggle label="Came to the dinner" checked={attended} onChange={setAttended} disabled={person.hasItems && attended} hint={person.hasItems ? "Has items, so they can't be marked absent." : undefined} />
            <Toggle label="🎂 Birthday guest (pays nothing)" checked={birthday} onChange={(v) => { setBirthday(v); if (v) setContributor(false); }} />
            {!birthday && <Toggle label="Covers the birthday dinner & cake" checked={contributor} onChange={setContributor} />}
            <div className="grid grid-cols-2 gap-2">
              <Button variant="secondary" onClick={onAssign}>Add their items</Button>
              <Button onClick={() => onSave({ attended, isBirthday: birthday, isContributor: birthday ? false : contributor })}>Save</Button>
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={cx("flex justify-between", strong && "font-semibold")}>
      <span>{label}</span>
      <span className="money">{value}</span>
    </div>
  );
}

function Toggle({ label, checked, onChange, disabled, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; hint?: string }) {
  return (
    <label className={cx("flex min-h-12 items-start gap-3", disabled && "opacity-60")}>
      <input type="checkbox" className="mt-1 size-5" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {label}
        {hint && <span className="block text-sm text-gray-600">{hint}</span>}
      </span>
    </label>
  );
}

function AddPersonSheet({ onClose, onSubmit }: { onClose: () => void; onSubmit: (p: { firstName: string; lastName: string; nickname: string; isBirthday: boolean }) => void }) {
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [nick, setNick] = useState("");
  const [birthday, setBirthday] = useState(false);
  return (
    <Sheet open onClose={onClose} title="Add a person">
      <div className="space-y-4">
        <Field label="First name" htmlFor="ap-first"><input id="ap-first" className={inputClass} value={first} onChange={(e) => setFirst(e.target.value)} dir="auto" /></Field>
        <Field label="Last name" htmlFor="ap-last"><input id="ap-last" className={inputClass} value={last} onChange={(e) => setLast(e.target.value)} dir="auto" /></Field>
        <Field label="Nickname (only if two people share a name)" htmlFor="ap-nick"><input id="ap-nick" className={inputClass} value={nick} onChange={(e) => setNick(e.target.value)} dir="auto" /></Field>
        <Toggle label="🎂 Birthday guest" checked={birthday} onChange={setBirthday} />
        <Button className="w-full" disabled={!first.trim()} onClick={() => onSubmit({ firstName: first, lastName: last, nickname: nick, isBirthday: birthday })}>Add</Button>
      </div>
    </Sheet>
  );
}

function PaymentSheet({
  person,
  data,
  fmt,
  onClose,
  onRecord,
  onVoid,
}: {
  person: PersonRow;
  data: Dashboard;
  fmt: (s: string) => string;
  onClose: () => void;
  onRecord: (input: { amount: string; currency: "USD" | "LBP"; method: "cash" | "transfer" | "other"; note: string }) => void;
  onVoid: (paymentId: string, reason: string) => void;
}) {
  const currency = data.outing.currency;
  const balance = BigInt(person.final ?? "0") - BigInt(person.paid);
  const [amount, setAmount] = useState(balance > 0n ? toDecimalString(balance, currency) : "");
  const [cur, setCur] = useState<"USD" | "LBP">(currency);
  const [method, setMethod] = useState<"cash" | "transfer" | "other">("cash");
  const [note, setNote] = useState("");
  const [voiding, setVoiding] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const history = data.payments.filter((p) => p.participantId === person.id);
  return (
    <Sheet open onClose={onClose} title={person.name}>
      <div className="space-y-4">
        <Card className="space-y-1 text-sm">
          <Line label="Owes" value={fmt(person.final ?? "0")} />
          <Line label="Paid" value={fmt(person.paid)} />
          <Line label={balance < 0n ? "Refund due" : "Still owes"} value={fmt((balance < 0n ? -balance : balance).toString())} strong />
        </Card>
        <div className="space-y-3">
          <h3 className="font-semibold">Record a payment</h3>
          <div className="flex gap-2">
            <input aria-label="Amount" inputMode="decimal" className={inputClass} value={amount} onChange={(e) => setAmount(e.target.value)} />
            {data.outing.rate && (
              <select aria-label="Currency" className={`${inputClass} w-28`} value={cur} onChange={(e) => setCur(e.target.value as "USD" | "LBP")}>
                <option value="USD">USD</option>
                <option value="LBP">LBP</option>
              </select>
            )}
          </div>
          <div className="grid grid-cols-3 gap-2">
            {(["cash", "transfer", "other"] as const).map((m) => (
              <button key={m} type="button" aria-pressed={method === m} onClick={() => setMethod(m)}
                className={cx("h-11 rounded-[10px] border text-sm capitalize", method === m ? "border-navy-900 bg-navy-900 text-white" : "border-gray-200")}>
                {m}
              </button>
            ))}
          </div>
          <input aria-label="Note" placeholder="Note (optional)" className={inputClass} value={note} onChange={(e) => setNote(e.target.value)} />
          <Button className="w-full" disabled={!amount.trim()} onClick={() => onRecord({ amount, currency: cur, method, note })}>Record payment</Button>
        </div>
        {history.length > 0 && (
          <div className="space-y-2">
            <h3 className="font-semibold">History</h3>
            {history.map((p) => (
              <div key={p.id} className={cx("rounded-[10px] bg-gray-50 px-3 py-2 text-sm", p.voided && "line-through opacity-60")}>
                <div className="flex justify-between gap-2">
                  <span>{new Date(p.recordedAt).toLocaleString()} · {p.method}{p.note && ` · ${p.note}`}</span>
                  <span className="money">{formatMoney(BigInt(p.amountMinor), p.currency)}</span>
                </div>
                {p.voided ? (
                  <p className="text-xs">Voided: {p.voidReason}</p>
                ) : voiding === p.id ? (
                  <div className="mt-2 flex gap-2 no-underline">
                    <input aria-label="Reason" placeholder="Why remove it?" className={`${inputClass} h-10`} value={voidReason} onChange={(e) => setVoidReason(e.target.value)} />
                    <Button variant="danger" className="h-10 px-3 text-sm" disabled={voidReason.trim().length < 3} onClick={() => { onVoid(p.id, voidReason); setVoiding(null); setVoidReason(""); }}>Void</Button>
                  </div>
                ) : (
                  <button type="button" className="mt-1 text-xs font-medium text-blue-600" onClick={() => setVoiding(p.id)}>Void this payment</button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </Sheet>
  );
}
