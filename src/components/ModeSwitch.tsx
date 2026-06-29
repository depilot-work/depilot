"use client";

import { useMode, type UiMode } from "@/mode/ModeProvider";

// App-level Lite/Advanced mode as a two-state segmented control. The lit segment IS the active
// mode, so the on/off state is unambiguous (the old single pill couldn't show it).
// "Lite" is the display label for the internal "retail" key — the key is kept unchanged so
// persisted localStorage (stablelp.uiMode) and ?mode= share links keep working.
const SEGMENTS: { mode: UiMode; label: string; title: string }[] = [
  { mode: "retail", label: "Lite", title: "Guided flow — amounts & swaps are sized for you" },
  {
    mode: "advanced",
    label: "Advanced",
    title: "Raw parameters — full addresses, AllocLeg / WithdrawToParams & calldata",
  },
];

export function ModeSwitch({ className = "" }: { className?: string }) {
  const { mode, setMode } = useMode();
  return (
    <div
      role="tablist"
      aria-label="Interface mode"
      className={`inline-flex items-center gap-0.5 rounded-[9px] border border-line2 bg-s2 p-0.5 ${className}`}
    >
      {SEGMENTS.map((s) => {
        const active = mode === s.mode;
        return (
          <button
            key={s.mode}
            role="tab"
            aria-selected={active}
            title={s.title}
            onClick={() => setMode(s.mode)}
            className={`rounded-[7px] px-2.5 py-1 text-[12px] font-semibold transition ${
              active ? "bg-accent-soft text-accent" : "text-tx2 hover:text-tx"
            }`}
          >
            {s.label}
          </button>
        );
      })}
    </div>
  );
}
