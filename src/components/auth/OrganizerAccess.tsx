"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { organizerLogin } from "@/server/actions/auth";
import { Notice } from "../ui";

/**
 * Opened from the private organizer link (…/login#k=…). The key lives in the
 * URL fragment, which browsers never send to servers or put in logs.
 * Signs this phone in and goes to the dashboard — no PIN.
 */
export function LoginForm({ outingId }: { outingId: string }) {
  const router = useRouter();
  const [state, setState] = useState<"working" | "missing" | "error">("working");
  const [error, setError] = useState<string | null>(null);

  // A different link pasted into this same tab only changes the #fragment: start over.
  useEffect(() => {
    const onHash = () => window.location.reload();
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    const key = new URLSearchParams(window.location.hash.slice(1)).get("k");
    if (!key) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the fragment is only readable after mount
      setState("missing");
      return;
    }
    let cancelled = false;
    void organizerLogin(outingId, key).then((res) => {
      if (cancelled) return;
      if (res.ok) {
        // drop the key from the address bar and history
        window.history.replaceState(null, "", window.location.pathname);
        router.replace(`/o/${outingId}`);
      } else {
        setError(res.error);
        setState("error");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [outingId, router]);

  if (state === "working") return <Notice>Opening your organizer view…</Notice>;
  if (state === "missing") {
    return (
      <Notice tone="warning">
        Open this page with the full <strong>organizer link</strong> you saved when you shared the outing. It ends with{" "}
        <code>#k=…</code>. The guest link won&apos;t work here.
      </Notice>
    );
  }
  return <Notice tone="danger">{error}</Notice>;
}
