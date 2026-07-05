"use client";

import { useState } from "react";

type Context = "allocate" | "withdraw";

const COPY: Record<Context, { title: string; body: string }> = {
  allocate: {
    title: "Smart allocate",
    body: "The planner will read your idle size & composition and open positions, then pick the cheapest path — which pools, swap vs. no-swap, open vs. top-up, one transaction or several.",
  },
  withdraw: {
    title: "Smart withdraw",
    body: "The planner will choose idle vs. positions, the swap direction, and how many transactions to deliver your requested stable at the lowest cost.",
  },
};

// Dual-mode "✨ Optimize" chip. When `onOptimize` is provided (Allocate), it's an active button that
// runs the deterministic planner to auto-fill the pool cards. Without it (Withdraw), it stays a stub:
// clicking opens a teaser popover that ends in "Coming soon" — the anchor for the upcoming planner
// on top of lib/planner/{allocate,withdraw}.ts.
export function OptimizeChip({
  context,
  className = "",
  onOptimize,
  ready = true,
}: {
  context: Context;
  className?: string;
  onOptimize?: () => void;
  ready?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const copy = COPY[context];
  const active = !!onOptimize;

  if (active) {
    return (
      <div className={`relative ${className}`}>
        <button
          type="button"
          onClick={onOptimize}
          disabled={!ready}
          title="Auto-fill amounts across pools from idle & pool depth"
          className="inline-flex items-center gap-1.5 rounded-[9px] border border-accent-line bg-accent-soft px-3 py-1.5 text-[12.5px] font-semibold text-accent transition hover:border-accent disabled:cursor-not-allowed disabled:opacity-50"
        >
          <span aria-hidden>✨</span>
          Optimize
        </button>
      </div>
    );
  }

  return (
    <div className={`relative ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title="AI path planner — coming soon"
        className="inline-flex items-center gap-1.5 rounded-[9px] border border-accent-line bg-accent-soft px-3 py-1.5 text-[12.5px] font-semibold text-accent transition hover:border-accent"
      >
        <span aria-hidden>✨</span>
        Optimize
        <span className="rounded-full border border-line2 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[.04em] text-tx3">
          Soon
        </span>
      </button>

      {open && (
        <>
          {/* click-away backdrop */}
          <button
            type="button"
            aria-label="Close"
            className="fixed inset-0 z-10 cursor-default"
            onClick={() => setOpen(false)}
          />
          <div className="absolute right-0 z-20 mt-2 w-[290px] rounded-[12px] border border-line2 bg-s2 p-3.5 text-left shadow-xl">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold text-tx">
              <span aria-hidden>✨</span> {copy.title}
            </div>
            <p className="mt-1.5 text-[12px] leading-relaxed text-tx2">{copy.body}</p>
            <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-full border border-accent-line bg-accent-soft px-2 py-0.5 text-[11px] font-semibold text-accent">
              <span className="dot-live" /> Coming soon
            </div>
          </div>
        </>
      )}
    </div>
  );
}
