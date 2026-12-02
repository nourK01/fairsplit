"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { type PublishResult, publishOuting } from "@/server/actions/setup";
import { CopyButton } from "../CopyButton";
import { ActionBar, Button, Card, Field, Notice } from "../ui";
import { stepHref, type StepSlug } from "./steps";

export interface Readiness {
  label: string;
  ok: boolean;
  fix: StepSlug;
}

export function ShareStep({
  outingId,
  title,
  summary,
  readiness,
}: {
  outingId: string;
  title: string;
  summary: { label: string; value: string }[];
  readiness: Readiness[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PublishResult | null>(null);
  const [savedIt, setSavedIt] = useState(false);
  const ready = readiness.every((r) => r.ok);

  function publish() {
    setError(null);
    start(async () => {
      const res = await publishOuting(outingId);
      if (!res.ok) return setError(res.error);
      setResult({ guestLink: res.guestLink, organizerLink: res.organizerLink });
    });
  }

  // ---------------------------------------------------------------- after publishing (shown once)
  if (result) {
    const message = `🎂 ${title}\nTap your name and pick what you ordered — FairSplit works out what you owe:\n${result.guestLink}`;
    return (
      <div className="space-y-5">
        <Notice tone="success">Your outing is ready to share.</Notice>

        <Card className="space-y-3">
          <h2 className="font-semibold">Guest link: send this to the group</h2>
          <p className="break-all rounded-[10px] bg-gray-50 px-3 py-2 text-sm">{result.guestLink}</p>
          <div className="flex flex-wrap gap-2">
            <a
              className="inline-flex h-12 items-center rounded-[10px] bg-navy-900 px-5 font-medium text-white"
              href={`https://wa.me/?text=${encodeURIComponent(message)}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Share on WhatsApp
            </a>
            <CopyButton text={result.guestLink} label="Copy link" />
          </div>
        </Card>

        <Card className="space-y-3 border-warning/40">
          <h2 className="font-semibold">Your organizer link: keep it to yourself</h2>
          <p className="text-sm text-gray-600">
            This phone is already signed in. The organizer link opens the dashboard on any other phone, so don&apos;t send
            it to the group. Save it in your notes in case you switch phones.
          </p>
          <Field label="Organizer link">
            <p className="break-all rounded-[10px] bg-gray-50 px-3 py-2 text-sm">{result.organizerLink}</p>
            <CopyButton text={result.organizerLink} label="Copy organizer link" />
          </Field>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-0.5 size-5" checked={savedIt} onChange={(e) => setSavedIt(e.target.checked)} />
            I&apos;ve saved my organizer link.
          </label>
        </Card>

        <ActionBar>
          <Button className="flex-1" disabled={!savedIt} onClick={() => router.push(`/o/${outingId}`)}>
            Go to the dashboard
          </Button>
        </ActionBar>
      </div>
    );
  }

  // ---------------------------------------------------------------- review
  return (
    <div className="space-y-5">
      <Card className="divide-y divide-gray-200 p-0">
        {summary.map((s) => (
          <div key={s.label} className="flex justify-between gap-4 px-4 py-3">
            <span className="text-gray-600">{s.label}</span>
            <span className="money text-right font-medium" dir="auto">{s.value}</span>
          </div>
        ))}
      </Card>

      {!ready && (
        <Notice tone="warning">
          <p className="mb-2 font-medium">Before sharing:</p>
          <ul className="space-y-1">
            {readiness.filter((r) => !r.ok).map((r) => (
              <li key={r.label}>
                • {r.label} —{" "}
                <Link className="underline" href={stepHref(outingId, r.fix)}>
                  fix it
                </Link>
              </li>
            ))}
          </ul>
        </Notice>
      )}

      {error && <Notice tone="danger">{error}</Notice>}
      <ActionBar>
        <Button variant="secondary" onClick={() => router.push(stepHref(outingId, "money"))}>
          Back
        </Button>
        <Button className="flex-1" disabled={pending || !ready} onClick={publish}>
          {pending ? "Creating links…" : "Create guest link"}
        </Button>
      </ActionBar>
    </div>
  );
}
