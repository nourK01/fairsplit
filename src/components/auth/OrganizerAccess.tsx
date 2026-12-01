"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { organizerLogin, recoverOrganizerPin } from "@/server/actions/auth";
import { CopyButton } from "../CopyButton";
import { ActionBar, Button, Card, Field, inputClass, Notice } from "../ui";

/** The organizer link carries its key in the URL fragment (#k=…), never sent to servers in requests or logs. */
function useAdminKey() {
  const [key, setKey] = useState<string | null>(null);
  useEffect(() => {
    const k = new URLSearchParams(window.location.hash.slice(1)).get("k");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reading the URL fragment is only possible after mount
    setKey(k ?? "");
  }, []);
  return key;
}

function PinField({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (v: string) => void }) {
  return (
    <Field label={label} htmlFor={id}>
      <input
        id={id}
        type="password"
        inputMode="numeric"
        autoComplete="off"
        maxLength={6}
        className={`${inputClass} text-center text-xl tracking-[0.5em]`}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
      />
    </Field>
  );
}

function MissingKey() {
  return (
    <Notice tone="warning">
      Open this page using the full <strong>organizer link</strong> you saved when you shared the outing. It ends with{" "}
      <code>#k=…</code>. The guest link won&apos;t work here.
    </Notice>
  );
}

export function LoginForm({ outingId }: { outingId: string }) {
  const router = useRouter();
  const adminKey = useAdminKey();
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  if (adminKey === null) return null;
  if (!adminKey) return <MissingKey />;

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        start(async () => {
          const res = await organizerLogin(outingId, adminKey, pin);
          if (!res.ok) {
            setPin("");
            return setError(res.error);
          }
          router.push(`/o/${outingId}`);
        });
      }}
    >
      <Card>
        <PinField id="pin" label="Organizer PIN" value={pin} onChange={setPin} />
      </Card>
      {error && <Notice tone="danger">{error}</Notice>}
      <p className="text-center text-sm">
        <Link className="text-blue-600 underline" href={`/o/${outingId}/recover#k=${adminKey}`}>
          Forgot your PIN?
        </Link>
      </p>
      <ActionBar>
        <Button type="submit" className="flex-1" disabled={pending || pin.length !== 6}>
          {pending ? "Checking…" : "Unlock"}
        </Button>
      </ActionBar>
    </form>
  );
}

export function RecoverForm({ outingId }: { outingId: string }) {
  const router = useRouter();
  const adminKey = useAdminKey();
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");
  const [pin2, setPin2] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [newCode, setNewCode] = useState<string | null>(null);
  const [pending, start] = useTransition();

  if (adminKey === null) return null;
  if (!adminKey) return <MissingKey />;

  if (newCode) {
    return (
      <div className="space-y-5">
        <Notice tone="success">Your new PIN is set. Other devices have been signed out.</Notice>
        <Card className="space-y-3">
          <h2 className="font-semibold">Your new recovery code</h2>
          <p className="text-sm text-gray-600">The old code no longer works. Save this one now. We can&apos;t show it again.</p>
          <p className="rounded-[10px] bg-gray-50 px-3 py-2 font-mono text-lg tracking-wider">{newCode}</p>
          <CopyButton text={newCode} label="Copy recovery code" />
        </Card>
        <ActionBar>
          <Button className="flex-1" onClick={() => router.push(`/o/${outingId}`)}>
            Go to the dashboard
          </Button>
        </ActionBar>
      </div>
    );
  }

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        start(async () => {
          const res = await recoverOrganizerPin(outingId, adminKey, code, pin, pin2);
          if (!res.ok) return setError(res.error);
          setNewCode(res.recoveryCode);
        });
      }}
    >
      <Card className="space-y-4">
        <Field label="Recovery code" htmlFor="code" hint="Shown when you shared the outing, like K7QX-M2PA-9WRT.">
          <input
            id="code"
            className={`${inputClass} font-mono uppercase tracking-wider`}
            autoComplete="off"
            autoCapitalize="characters"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </Field>
        <PinField id="pin" label="New 6-digit PIN" value={pin} onChange={setPin} />
        <PinField id="pin2" label="Type it again" value={pin2} onChange={setPin2} />
      </Card>
      {error && <Notice tone="danger">{error}</Notice>}
      <ActionBar>
        <Button type="submit" className="flex-1" disabled={pending || !code.trim() || pin.length !== 6 || pin2.length !== 6}>
          {pending ? "Checking…" : "Set new PIN"}
        </Button>
      </ActionBar>
    </form>
  );
}
