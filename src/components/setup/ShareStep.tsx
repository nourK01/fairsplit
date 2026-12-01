"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { type PublishResult, publishOuting } from "@/server/actions/setup";
import { CopyButton } from "../CopyButton";
import { ActionBar, Button, Card, Field, inputClass, Notice } from "../ui";
import { stepHref, type StepSlug } from "./steps";

export interface Readiness {
  label: string;
  ok: boolean;
  fix: StepSlug;
}

function PinInput({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <input
      id={id}
      type="password"
      inputMode="numeric"
      autoComplete="new-password"
      maxLength={6}
      className={`${inputClass} text-center text-xl tracking-[0.5em]`}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
    />
  );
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
  const [pin, setPin] = useState("");
  const [pin2, setPin2] = useState("");
  const [result, setResult] = useState<PublishResult | null>(null);
  const [savedIt, setSavedIt] = useState(false);
  const ready = readiness.every((r) => r.ok);

  function publish(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    start(async () => {
      const res = await publishOuting(outingId, pin, pin2);
      if (!res.ok) return setError(res.error);
      setResult({ guestLink: res.guestLink, organizerLink: res.organizerLink, recoveryCode: res.recoveryCode });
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
          <h2 className="font-semibold">Save these two now: only you should have them</h2>
          <p className="text-sm text-gray-600">
            This phone stays signed in. To manage the outing from another device, you&apos;ll need your <strong>organizer link</strong> and your PIN.
            If you forget the PIN, the <strong>recovery code</strong> lets you set a new one. We can&apos;t show these again.
          </p>
          <Field label="Organizer link (keep private — don't send it to the group)">
            <p className="break-all rounded-[10px] bg-gray-50 px-3 py-2 text-sm">{result.organizerLink}</p>
            <CopyButton text={result.organizerLink} label="Copy organizer link" />
          </Field>
          <Field label="Recovery code">
            <p className="rounded-[10px] bg-gray-50 px-3 py-2 font-mono text-lg tracking-wider">{result.recoveryCode}</p>
            <CopyButton text={result.recoveryCode} label="Copy recovery code" />
          </Field>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-0.5 size-5" checked={savedIt} onChange={(e) => setSavedIt(e.target.checked)} />
            I&apos;ve saved my organizer link and recovery code somewhere safe (e.g. a password manager or notes).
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

  // ---------------------------------------------------------------- review + PIN
  return (
    <form onSubmit={publish} className="space-y-5" noValidate>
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

      <Card className="space-y-4">
        <div>
          <h2 className="font-semibold">Choose a 6-digit organizer PIN</h2>
          <p className="text-sm text-gray-600">You&apos;ll need it to manage this outing from another device. Don&apos;t share it with guests.</p>
        </div>
        <Field label="PIN" htmlFor="pin">
          <PinInput id="pin" value={pin} onChange={setPin} />
        </Field>
        <Field label="Type it again" htmlFor="pin2">
          <PinInput id="pin2" value={pin2} onChange={setPin2} />
        </Field>
      </Card>

      {error && <Notice tone="danger">{error}</Notice>}
      <ActionBar>
        <Button variant="secondary" onClick={() => router.push(stepHref(outingId, "money"))}>
          Back
        </Button>
        <Button type="submit" className="flex-1" disabled={pending || !ready || pin.length !== 6 || pin2.length !== 6}>
          {pending ? "Creating link…" : "Create guest link"}
        </Button>
      </ActionBar>
    </form>
  );
}
