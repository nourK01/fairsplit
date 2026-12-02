"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { checkAccess, joinAsExisting, joinAsNew, requestAccess } from "@/server/actions/guest";
import { Button, Card, Field, inputClass, Notice } from "../ui";

interface Person {
  id: string;
  name: string;
  isBirthday: boolean;
  taken: boolean;
}

export function JoinScreen({
  slug,
  title,
  place,
  people,
  waitingForApproval,
}: {
  slug: string;
  title: string;
  place: string;
  people: Person[];
  waitingForApproval: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"pick" | "new" | "taken">(people.length ? "pick" : "new");
  const [picked, setPicked] = useState<Person | null>(null);
  const [search, setSearch] = useState("");
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [nickname, setNickname] = useState("");
  const [needNickname, setNeedNickname] = useState(false);
  const [waiting, setWaiting] = useState(waitingForApproval);

  const visible = useMemo(
    () => people.filter((p) => p.name.toLowerCase().includes(search.trim().toLowerCase())),
    [people, search],
  );

  // While waiting for the organizer, check back every few seconds.
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(async () => {
      const res = await checkAccess(slug);
      if (res.ok && res.status === "redeemed") router.refresh();
      if (res.ok && (res.status === "denied" || res.status === "none" || res.status === "unknown")) {
        setWaiting(false);
        if (res.status === "denied") setError("The organizer didn't approve this. Ask them directly.");
      }
    }, 4000);
    return () => clearInterval(t);
  }, [waiting, slug, router]);

  function pick(p: Person) {
    setError(null);
    if (p.taken) {
      setPicked(p);
      setMode("taken");
      return;
    }
    start(async () => {
      const res = await joinAsExisting(slug, p.id);
      if (!res.ok) {
        if (res.code === "ALREADY_JOINED") {
          setPicked(p);
          setMode("taken");
          return;
        }
        return setError(res.error);
      }
      router.refresh();
    });
  }

  function submitNew(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    start(async () => {
      const res = await joinAsNew(slug, { firstName: first, lastName: last, nickname });
      if (!res.ok) {
        if (res.code === "DUPLICATE_NAME") setNeedNickname(true);
        return setError(
          res.code === "DUPLICATE_NAME"
            ? "Someone with that name is already here. If that's you, go back and tap your name. Otherwise add a nickname."
            : res.error,
        );
      }
      router.refresh();
    });
  }

  function askOrganizer() {
    if (!picked) return;
    setError(null);
    start(async () => {
      const res = await requestAccess(slug, picked.id);
      if (!res.ok) return setError(res.error);
      setWaiting(true);
    });
  }

  return (
    <main className="mx-auto w-full max-w-md flex-1 px-4 pb-16 pt-8">
      <p className="text-sm font-medium text-blue-600">You&apos;re invited to split the bill</p>
      <h1 className="mt-1 text-2xl font-semibold">🎂 {title}</h1>
      {place && <p className="text-gray-600">{place}</p>}

      {waiting ? (
        <div className="mt-6 space-y-3">
          <Notice>
            Waiting for the organizer to let you back in{picked ? ` as ${picked.name}` : ""}. Keep this page open. It
            continues by itself once they approve.
          </Notice>
        </div>
      ) : mode === "pick" ? (
        <div className="mt-6 space-y-4">
          <h2 className="font-semibold">Tap your name</h2>
          {people.length > 8 && (
            <input
              aria-label="Find your name"
              placeholder="Find your name"
              className={inputClass}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              dir="auto"
            />
          )}
          <ul className="space-y-2">
            {visible.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => pick(p)}
                  className="flex min-h-14 w-full items-center justify-between rounded-[12px] border border-gray-200 bg-white px-4 text-left hover:border-navy-700 disabled:opacity-60"
                >
                  <span className="font-medium" dir="auto">
                    {p.isBirthday && "🎂 "}
                    {p.name}
                  </span>
                  {p.taken && <span className="text-sm text-gray-600">already joined</span>}
                </button>
              </li>
            ))}
          </ul>
          <Button variant="secondary" className="w-full" onClick={() => setMode("new")}>
            I&apos;m not on the list
          </Button>
        </div>
      ) : mode === "taken" && picked ? (
        <div className="mt-6 space-y-4">
          <Card className="space-y-2">
            <p className="font-semibold">{picked.name} has already joined on another phone.</p>
            <p className="text-sm text-gray-600">
              If that&apos;s you on a new phone, ask the organizer to let you back in. Your items stay exactly as you left them.
            </p>
          </Card>
          <Button className="w-full" onClick={askOrganizer} disabled={pending}>
            Ask the organizer to let me in
          </Button>
          <Button variant="ghost" className="w-full" onClick={() => setMode("pick")}>
            That&apos;s not me — go back
          </Button>
        </div>
      ) : (
        <form onSubmit={submitNew} className="mt-6 space-y-4" noValidate>
          <h2 className="font-semibold">Your name</h2>
          <Field label="First name" htmlFor="first">
            <input id="first" className={inputClass} value={first} onChange={(e) => setFirst(e.target.value)} autoComplete="given-name" dir="auto" />
          </Field>
          <Field label="Last name" htmlFor="last">
            <input id="last" className={inputClass} value={last} onChange={(e) => setLast(e.target.value)} autoComplete="family-name" dir="auto" />
          </Field>
          {needNickname && (
            <Field label="Nickname" htmlFor="nick" hint="So people can tell you apart.">
              <input id="nick" className={inputClass} value={nickname} onChange={(e) => setNickname(e.target.value)} dir="auto" />
            </Field>
          )}
          <Button type="submit" className="w-full" disabled={pending || !first.trim() || !last.trim()}>
            {pending ? "Joining…" : "Join"}
          </Button>
          {people.length > 0 && (
            <Button variant="ghost" className="w-full" onClick={() => setMode("pick")}>
              Back to the list
            </Button>
          )}
        </form>
      )}
      {error && <div className="mt-4"><Notice tone="danger">{error}</Notice></div>}
      <p className="mt-8 text-center text-sm text-gray-600">No account needed. This phone remembers you for this outing.</p>
    </main>
  );
}
