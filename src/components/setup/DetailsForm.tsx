"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { createOuting, saveDetails } from "@/server/actions/setup";
import type { DetailsInput } from "@/lib/setup-schemas";
import { ActionBar, Button, Field, inputClass, Notice } from "../ui";
import { stepHref } from "./steps";

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Step 1. Creates the outing when there's no outingId yet; otherwise edits it. */
export function DetailsForm({ outingId, initial }: { outingId?: string; initial?: DetailsInput }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<DetailsInput>(
    initial ?? { title: "", celebrationDate: "", placeName: "", expectedAttendees: 10 },
  );
  const set = <K extends keyof DetailsInput>(k: K, v: DetailsInput[K]) => setForm((f) => ({ ...f, [k]: v }));
  // Kept as typed so the field can be cleared and retyped; validated on save.
  const [count, setCount] = useState(String(form.expectedAttendees));

  // Default to today in the guest's own timezone — only knowable in the browser.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time default after mount
    if (!initial) setForm((f) => (f.celebrationDate ? f : { ...f, celebrationDate: today() }));
  }, [initial]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    start(async () => {
      const input = { ...form, expectedAttendees: Number(count) };
      const res = outingId ? await saveDetails(outingId, input) : await createOuting(input);
      // createOuting redirects on success, so only failures return here.
      if (!res.ok) return setError(res.error);
      if (outingId) router.push(stepHref(outingId, "people"));
    });
  }

  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
      <Field label="What are we celebrating?" htmlFor="title" hint="e.g. Ali's 30th birthday">
        <input
          id="title"
          className={inputClass}
          value={form.title}
          onChange={(e) => set("title", e.target.value)}
          maxLength={120}
          autoComplete="off"
          required
        />
      </Field>
      <Field label="Date" htmlFor="date">
        <input
          id="date"
          type="date"
          className={inputClass}
          value={form.celebrationDate}
          onChange={(e) => set("celebrationDate", e.target.value)}
          required
        />
      </Field>
      <Field label="Restaurant or place" htmlFor="place" hint="Optional">
        <input
          id="place"
          className={inputClass}
          value={form.placeName}
          onChange={(e) => set("placeName", e.target.value)}
          maxLength={120}
          autoComplete="off"
        />
      </Field>
      <Field label="How many people are coming?" htmlFor="count" hint="Including the birthday guests. You can change this later.">
        <input
          id="count"
          type="number"
          inputMode="numeric"
          min={1}
          max={100}
          className={inputClass}
          value={count}
          onChange={(e) => setCount(e.target.value.replace(/\D/g, "").slice(0, 3))}
          required
        />
      </Field>
      {error && <Notice tone="danger">{error}</Notice>}
      <ActionBar>
        <Button type="submit" className="flex-1" disabled={pending}>
          {pending ? "Saving…" : "Next"}
        </Button>
      </ActionBar>
    </form>
  );
}
