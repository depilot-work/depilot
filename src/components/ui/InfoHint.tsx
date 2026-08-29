"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

// A "?" affordance next to a metric label that reveals a sentence or three explaining it.
//
// This is a *toggletip*, not a tooltip: the trigger is a real <button> holding open state, so the
// text is reachable by tap and by screen reader — a hover-only CSS popup would be neither, and it
// would also fail WCAG 1.4.13, which requires the content be dismissible (Esc) and hoverable
// (the pointer can travel into it without it vanishing). Hover is therefore an *enhancement* over
// the button, and the popup lives inside the hovered wrapper so moving onto it keeps it open.
//
// POSITIONING. The popup was `absolute bottom-full` — always upward, with the caller naming the edge
// it hung from. Two things broke that, and both were invisible until someone looked at the screen:
//
//   1. `absolute` is clipped by any ancestor with `overflow-hidden`. The manager hero is exactly
//      that (it clips its own blurred accent glow), so both hero hints — "Earned" and
//      "Pool APR · plan" — had their tops sliced off by the card they live in.
//   2. Always-upward has nowhere to go near the top of the viewport, and the "Earned" text is 1330
//      characters: over 400px tall, against ~250px of room above the tile.
//
// So the popup is now `fixed` and placed from the trigger's rect: it escapes every clipping ancestor
// (nothing here establishes a containing block — no transform/filter/will-change on the way up),
// flips below when there is not enough room above, and is clamped into the viewport horizontally.
// `align` stays as the *preference* for which edge it hangs from; the clamp overrides it rather than
// letting the box hang off-screen, which is what the four hand-tuned variants were approximating.
// A `max-h` with internal scroll is the last resort for a hint taller than the whole viewport.
//
// Fixed means it does not travel with the page, so scrolling closes it — the same dismissal the
// button, Esc and an outside press already offer.
const GAP = 8; // px between trigger and popup
const EDGE = 8; // px of viewport breathing room

export type HintAlign = "start" | "end" | "end-sm-start" | "start-sm-end";

/** Does this alignment hang from the trigger's RIGHT edge at the current breakpoint? */
function anchorsRight(align: HintAlign, wide: boolean): boolean {
  switch (align) {
    case "start":
      return false;
    case "end":
      return true;
    case "end-sm-start":
      return !wide;
    case "start-sm-end":
      return wide;
  }
}

type Coords = { top: number; left: number };

export function InfoHint({
  text,
  label,
  align = "start",
  className = "",
}: {
  text: string;
  /** Metric name, used for the trigger's accessible name ("What is Tick range?"). */
  label?: string;
  /** Which edge the popup prefers to hang from; the viewport clamp wins over it. */
  align?: HintAlign;
  className?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<Coords | null>(null);
  const wrap = useRef<HTMLSpanElement>(null);
  const pop = useRef<HTMLSpanElement>(null);

  const place = useCallback(() => {
    const trigger = wrap.current?.getBoundingClientRect();
    const box = pop.current;
    if (!trigger || !box) return;
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    // Above by default — it keeps the trigger's own row visible while reading. Below only when the
    // text genuinely does not fit above, which is the case this whole change exists for.
    const fitsAbove = trigger.top - GAP - h >= EDGE;
    const top = fitsAbove ? trigger.top - GAP - h : Math.min(trigger.bottom + GAP, Math.max(EDGE, vh - h - EDGE));

    const wide = typeof window.matchMedia === "function" ? window.matchMedia("(min-width: 640px)").matches : true;
    const preferred = anchorsRight(align, wide) ? trigger.right - w : trigger.left;
    const left = Math.max(EDGE, Math.min(preferred, vw - w - EDGE));

    setCoords({ top, left });
  }, [align]);

  // Layout effect, not effect: measure and place before paint, so the popup never shows at 0,0 first.
  // Placing it IS the effect's purpose — the coordinates cannot be known until the box has a size,
  // and the box has no size until it is mounted.
  /* eslint-disable react-hooks/set-state-in-effect -- the measured position is the effect's product */
  useLayoutEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }
    place();
  }, [open, place]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Esc dismisses (WCAG 1.4.13) and a press elsewhere closes a tapped-open hint. `pointerdown`
  // rather than `mousedown` so a tap outside closes it on touch too. Scrolling closes it because a
  // fixed box would otherwise sit still while its trigger slides away; resize re-places instead of
  // closing, since a rotation should not punish someone mid-sentence.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onDown = (e: Event) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onScroll = () => setOpen(false);
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });
    window.addEventListener("resize", place, { passive: true });
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("scroll", onScroll, { capture: true });
      window.removeEventListener("resize", place);
    };
  }, [open, place]);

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
          ref={pop}
          role="tooltip"
          // Hidden for the one frame between mount and measurement; `invisible` keeps it in layout so
          // offsetHeight is real, which `display: none` would not.
          className={`fixed z-30 max-h-[70vh] w-64 max-w-[min(16rem,calc(100vw-16px))] overflow-y-auto rounded-[10px] border border-line2 bg-s2 px-3 py-2 text-[11.5px] font-normal leading-[1.45] text-tx2 shadow-xl ${
            coords ? "" : "invisible"
          }`}
          style={coords ? { top: coords.top, left: coords.left } : { top: 0, left: 0 }}
        >
          {text}
        </span>
      )}
    </span>
  );
}
