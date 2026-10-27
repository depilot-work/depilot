"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { afterPaint } from "@/lib/gtmLoader";

// Warms /app for the marketing pages (task_178). Their links to it carry `prefetch={false}`: the default
// viewport prefetch pulled /app's RSC and ~183 KiB of wallet chunks on idle, sometimes a few ms before the
// first paint on a slow host, and Lighthouse then counted all of it into the landing's LCP (4.1 / 6.9 s).
// Here the same prefetch runs after the page has painted, one idle tick after gtm.js, or at once on the
// first touch — and the links read from the cache it fills, so "Open the app" stays instant.
// Skipped on Save-Data and 2G: there it is bytes the visitor pays for and may never use.
export function AppPrefetch() {
  const router = useRouter();
  useEffect(() => {
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (conn?.saveData || /(^|-)2g$/.test(conn?.effectiveType ?? "")) return;

    let done = false;
    const opts: AddEventListenerOptions = { passive: true, capture: true };
    const events = ["pointerdown", "touchstart", "focusin"] as const;
    const warm = () => {
      if (done) return;
      done = true;
      for (const e of events) window.removeEventListener(e, warm, opts);
      router.prefetch("/app");
    };
    for (const e of events) window.addEventListener(e, warm, opts);
    const cancel = afterPaint(() => window.setTimeout(warm, 0));
    return () => {
      done = true;
      cancel();
      for (const e of events) window.removeEventListener(e, warm, opts);
    };
  }, [router]);
  return null;
}
