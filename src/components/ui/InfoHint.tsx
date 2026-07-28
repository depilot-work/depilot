"use client";

import { useEffect, useId, useRef, useState } from "react";

// A "?" affordance next to a metric label that reveals a sentence or three explaining it.
//
// This is a *toggletip*, not a tooltip: the trigger is a real <button> holding open state, so the
// text is reachable by tap and by screen reader — a hover-only CSS popup would be neither, and it
// would also fail WCAG 1.4.13, which requires the content be dismissible (Esc) and hoverable
// (the pointer can travel into it without it vanishing). Hover is therefore an *enhancement* over
// the button, and the popup lives inside the hovered wrapper so moving onto it keeps it open.
//
// No positioning library: the popup opens upward and the caller says which edge it hangs from, so a
// hint in the last column hugs the right edge instead of overflowing the card. The consumer grid is
// 2 columns on mobile and 3 from `sm`, so "last column" moves with the breakpoint — hence the two
// responsive variants. That covers this codebase's only use without taking on its first UI dependency.
const ALIGN_CLASS = {
  start: "left-0",
  end: "right-0",
  /** Last column at 2 columns, not at 3. */
  "end-sm-start": "right-0 sm:left-0 sm:right-auto",
  /** Last column at 3 columns, not at 2. */
  "start-sm-end": "left-0 sm:right-0 sm:left-auto",
} as const;

export type HintAlign = keyof typeof ALIGN_CLASS;

export function InfoHint({
  text,
  label,
  align = "start",
  className = "",
}: {
  text: string;
  /** Metric name, used for the trigger's accessible name ("What is Tick range?"). */
  label?: string;
  /** Which edge the popup hangs from — see {@link ALIGN_CLASS}. */
  align?: keyof typeof ALIGN_CLASS;
  className?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);

  // Esc dismisses (WCAG 1.4.13) and a press elsewhere closes a tapped-open hint. `pointerdown`
  // rather than `mousedown` so a tap outside closes it on touch too.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onDown = (e: Event) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  // Hover is gated to a real mouse. Touch browsers synthesize pointerenter on tap, so an ungated
  // hover handler would open the hint and let the click that follows toggle it straight back shut —
  // i.e. it would never open on the devices that most need the button.
  const hoverOnly = (next: boolean) => (e: React.PointerEvent) => {
    if (e.pointerType === "mouse") setOpen(next);
  };

  return (
    <span
      ref={wrap}
      className={`relative inline-flex ${className}`}
      onPointerEnter={hoverOnly(true)}
      onPointerLeave={hoverOnly(false)}
    >
      <button
        type="button"
        // p/-m keeps the visual glyph small while giving the ≥24px tap target WCAG 2.5.8 wants.
        className="inline-flex h-[13px] w-[13px] items-center justify-center rounded-full border border-line2 p-[6px] -m-[6px] text-[9px] font-bold leading-none text-tx3 transition-colors hover:border-accent hover:text-accent focus-visible:border-accent focus-visible:text-accent focus-visible:outline-none"
        aria-label={label ? `What is ${label}?` : "More information"}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onClick={() => setOpen((v) => !v)}
        onFocus={() => setOpen(true)}
      >
        ?
      </button>
      {open && (
        <span
          id={id}
          role="tooltip"
          className={`absolute bottom-full z-20 mb-2 w-64 max-w-[min(16rem,70vw)] rounded-[10px] border border-line2 bg-s2 px-3 py-2 text-[11.5px] font-normal leading-[1.45] text-tx2 shadow-xl ${ALIGN_CLASS[align]}`}
        >
          {text}
        </span>
      )}
    </span>
  );
}
