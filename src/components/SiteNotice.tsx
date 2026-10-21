"use client";

import { useEffect, useState } from "react";
import { WarnIcon } from "@/components/ui/Icon";

// One-off site-wide notice for the v2.2.0 contracts deploy (task_182). Bump the id for a new notice
// (old dismissals stop applying); delete the component from layout.tsx once the deploy is done.
// UNTIL hides it on its own if the removal deploy is late.
const ID = "contracts-v2.2.0-2026-10-21";
const UNTIL = Date.parse("2026-10-22T12:00:00Z");
// The visual suite sets this key before load so the baselines stay notice-free (e2e/visual.spec.ts).
export const SITE_NOTICE_KEY = `unisafe.notice.dismissed:${ID}`;

export function SiteNotice() {
  // Server-rendered visible: most visitors never dismissed it, so no layout shift for them.
  const [hidden, setHidden] = useState(false);

  /* eslint-disable react-hooks/set-state-in-effect -- SSR-safe one-shot init from localStorage */
  useEffect(() => {
    let dismissed = false;
    try {
      dismissed = window.localStorage.getItem(SITE_NOTICE_KEY) === "1";
    } catch {}
    if (dismissed || Date.now() > UNTIL) setHidden(true);
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  if (hidden) return null;

  const dismiss = () => {
    setHidden(true);
    try {
      window.localStorage.setItem(SITE_NOTICE_KEY, "1");
    } catch {}
  };

  return (
    <div role="status" className="border-b border-[rgba(255,199,107,.18)] bg-[rgba(255,199,107,.06)]">
      <div className="flex items-center gap-2.5 px-4 py-2 sm:px-7">
        <WarnIcon size={15} aria-hidden className="flex-none text-warn" />
        <p className="min-w-0 flex-1 text-[12.5px] leading-snug text-tx2">
          <span className="font-semibold text-tx">Contract upgrade today.</span>{" "}
          <span className="sm:hidden">Some actions may pause briefly.</span>
          <span className="hidden sm:inline">
            Some operations may be temporarily unavailable. Existing managers and positions are unaffected.
          </span>
        </p>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss notice"
          className="-mr-1.5 inline-flex h-7 w-7 flex-none items-center justify-center rounded-[8px] text-tx3 transition hover:bg-s2 hover:text-tx focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden>
            <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </div>
  );
}
