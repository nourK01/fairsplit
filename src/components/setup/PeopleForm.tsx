"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import type { Currency } from "@/lib/engine/money";
import { nameKey, parseNameList } from "@/lib/names";
import { savePeople } from "@/server/actions/setup";
import { ActionBar, Button, Card, Field, inputClass, Notice } from "../ui";
import { stepHref } from "./steps";

interface Row {
  key: string;
  id?: string;
  firstName: string;
  lastName: string;
  nickname: string;
}

let seq = 0;
const newRow = (p: Partial<Row> = {}): Row => ({ key: `r${seq++}`, firstName: "", lastName: "", nickname: "", ...p });

export function PeopleForm({
  outingId,
  initialBirthday,
  initialOthers,
  initialCake,
  initialCakeCurrency,
  cakeOnReceipt,
}: {
  outingId: string;
  initialBirthday: Omit<Row, "key">[];
  initialOthers: Omit<Row, "key">[];
  initialCake: string;
  initialCakeCurrency: Currency;
  cakeOnReceipt: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [birthday, setBirthday] = useState<Row[]>(
    initialBirthday.length ? initialBirthday.map((p) => newRow(p)) : [newRow()],
  );
  const [others, setOthers] = useState<Row[]>(initialOthers.map((p) => newRow(p)));
  const [cake, setCake] = useState(initialCake);
  const [cakeCurrency, setCakeCurrency] = useState<Currency>(initialCakeCurrency);
  const [paste, setPaste] = useState("");
  const [showPaste, setShowPaste] = useState(false);

  // Rows whose name (and nickname) collide with another row.
  const duplicates = useMemo(() => {
    const counts = new Map<string, number>();
    const all = [...birthday, ...others].filter((r) => r.firstName.trim());
    const k = (r: Row) => `${nameKey(r.firstName, r.lastName)}|${nameKey(r.nickname)}`;
    for (const r of all) counts.set(k(r), (counts.get(k(r)) ?? 0) + 1);
    const nameOnly = new Map<string, number>();
    for (const r of all) nameOnly.set(nameKey(r.firstName, r.lastName), (nameOnly.get(nameKey(r.firstName, r.lastName)) ?? 0) + 1);
    return {
      clash: new Set(all.filter((r) => (counts.get(k(r)) ?? 0) > 1).map((r) => r.key)),
      sameName: new Set(all.filter((r) => (nameOnly.get(nameKey(r.firstName, r.lastName)) ?? 0) > 1).map((r) => r.key)),
    };
  }, [birthday, others]);

  const update = (list: "b" | "o", key: string, patch: Partial<Row>) =>
    (list === "b" ? setBirthday : setOthers)((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const remove = (list: "b" | "o", key: string) =>
    (list === "b" ? setBirthday : setOthers)((rows) => rows.filter((r) => r.key !== key));

  function addPasted() {
    const names = parseNameList(paste);
    setOthers((rows) => [
      ...rows.filter((r) => r.firstName.trim()),
      ...names.map((n) => newRow({ firstName: n.first, lastName: n.last })),
    ]);
    setPaste("");
    setShowPaste(false);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const b = birthday.filter((r) => r.firstName.trim());
    const o = others.filter((r) => r.firstName.trim());
    if (b.length === 0) return setError("Add at least one birthday guest.");
    if (duplicates.clash.size > 0) return setError("Two people have the same name. Add a nickname to tell them apart.");
    start(async () => {
      const res = await savePeople(outingId, {
        people: [
          ...b.map((r) => ({ id: r.id, firstName: r.firstName, lastName: r.lastName, nickname: r.nickname, isBirthday: true })),
          ...o.map((r) => ({ id: r.id, firstName: r.firstName, lastName: r.lastName, nickname: r.nickname, isBirthday: false })),
        ],
        cake: cakeOnReceipt ? "0" : cake,
        cakeCurrency,
      });
      if (!res.ok) return setError(res.error);
      router.push(stepHref(outingId, "receipt"));
    });
  }

  const personRow = (list: "b" | "o", r: Row, removable: boolean) => (
    <div key={r.key} className="space-y-2">
      <div className="flex gap-2">
        <input
          aria-label="First name"
          placeholder="First name"
          className={inputClass}
          value={r.firstName}
          onChange={(e) => update(list, r.key, { firstName: e.target.value })}
          maxLength={60}
          autoComplete="off"
          dir="auto"
        />
        <input
          aria-label="Last name"
          placeholder="Last name"
          className={inputClass}
          value={r.lastName}
          onChange={(e) => update(list, r.key, { lastName: e.target.value })}
          maxLength={60}
          autoComplete="off"
          dir="auto"
        />
        {removable && (
          <Button variant="ghost" className="px-3" aria-label={`Remove ${r.firstName || "this person"}`} onClick={() => remove(list, r.key)}>
            ✕
          </Button>
        )}
      </div>
      {duplicates.sameName.has(r.key) && (
        <input
          aria-label="Nickname"
          placeholder="Nickname to tell them apart"
          className={inputClass}
          value={r.nickname}
          onChange={(e) => update(list, r.key, { nickname: e.target.value })}
          maxLength={40}
          autoComplete="off"
          dir="auto"
        />
      )}
    </div>
  );

  return (
    <form onSubmit={submit} className="space-y-6" noValidate>
      <Card className="space-y-3">
        <h2 className="font-semibold">🎂 Birthday guests</h2>
        <p className="text-sm text-gray-600">They pay nothing. Everyone else covers their dinner.</p>
        {birthday.map((r) => personRow("b", r, birthday.length > 1))}
        <Button variant="ghost" className="px-2" onClick={() => setBirthday((rows) => [...rows, newRow()])}>
          + Add another birthday guest
        </Button>
      </Card>

      <Card className="space-y-3">
        <h2 className="font-semibold">Cake</h2>
        {cakeOnReceipt ? (
          <Notice>The cake is on the restaurant receipt, so its price comes from there.</Notice>
        ) : (
          <Field label="Cake price" htmlFor="cake" hint="Leave empty if there's no cake. Split among everyone except the birthday guests.">
            <div className="flex gap-2">
              <input
                id="cake"
                inputMode="decimal"
                className={inputClass}
                placeholder="0"
                value={cake}
                onChange={(e) => setCake(e.target.value)}
              />
              <select
                aria-label="Cake currency"
                className={`${inputClass} w-28`}
                value={cakeCurrency}
                onChange={(e) => setCakeCurrency(e.target.value as Currency)}
              >
                <option value="USD">USD</option>
                <option value="LBP">LBP</option>
              </select>
            </div>
          </Field>
        )}
      </Card>

      <Card className="space-y-3">
        <h2 className="font-semibold">Other guests <span className="font-normal text-gray-600">(optional)</span></h2>
        <p className="text-sm text-gray-600">Adding names now lets people tap their name instead of typing it. Anyone can also join with the link.</p>
        {others.map((r) => personRow("o", r, true))}
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" className="px-2" onClick={() => setOthers((rows) => [...rows, newRow()])}>
            + Add a person
          </Button>
          <Button variant="ghost" className="px-2" onClick={() => setShowPaste((v) => !v)} aria-expanded={showPaste}>
            Paste a list
          </Button>
        </div>
        {showPaste && (
          <div className="space-y-2">
            <textarea
              aria-label="Names, one per line"
              className={`${inputClass} h-32 py-2`}
              placeholder={"Maya Khoury\nOmar Saleh\nLina"}
              value={paste}
              onChange={(e) => setPaste(e.target.value)}
              dir="auto"
            />
            <Button variant="secondary" onClick={addPasted} disabled={!paste.trim()}>
              Add {parseNameList(paste).length || ""} names
            </Button>
          </div>
        )}
      </Card>

      {error && <Notice tone="danger">{error}</Notice>}
      <ActionBar>
        <Button variant="secondary" onClick={() => router.push(stepHref(outingId, "details"))}>
          Back
        </Button>
        <Button type="submit" className="flex-1" disabled={pending}>
          {pending ? "Saving…" : "Next"}
        </Button>
      </ActionBar>
    </form>
  );
}
