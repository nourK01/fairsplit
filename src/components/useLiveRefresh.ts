"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

/**
 * Keeps a page current: polls the outing's version every few seconds while the
 * tab is visible (and immediately when it becomes visible again) and refreshes
 * the server-rendered data when it changes. Reports when the connection drops.
 */
export function useLiveRefresh(slug: string, version: number, intervalMs = 4000) {
  const router = useRouter();
  const known = useRef(version);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    known.current = version;
  }, [version]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function tick() {
      if (stopped) return;
      if (document.visibilityState === "visible") {
        try {
          const res = await fetch(`/api/version/${slug}`, { cache: "no-store" });
          if (!res.ok) throw new Error(String(res.status));
          const { version: latest } = (await res.json()) as { version: number };
          setOffline(false);
          if (latest !== known.current) {
            known.current = latest;
            router.refresh();
          }
        } catch {
          setOffline(true);
        }
      }
      timer = setTimeout(tick, intervalMs);
    }

    const onVisible = () => {
      if (document.visibilityState === "visible") {
        clearTimeout(timer);
        void tick();
      }
    };
    timer = setTimeout(tick, intervalMs);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
    };
  }, [slug, intervalMs, router]);

  return { offline };
}
