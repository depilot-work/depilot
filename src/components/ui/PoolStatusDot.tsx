import type { PoolDotVariant } from "@/lib/poolStatus";

// A pool's status as a dot (task_187). Not `.dot-live`: that one means "in range" on a position card.
// Colour is never the only signal — idle/unknown are hollow rings and bad carries a 2px ring — and the
// text rides on aria-label (screen readers) and title (pointer hover).
//
// Class names are spelled out in full, not built from a template: globals.css defines them in
// `@layer components`, and Tailwind only emits the ones it finds literally in the sources.
const VARIANT_CLASS: Record<PoolDotVariant, string> = {
  ok: "pool-dot--ok",
  warn: "pool-dot--warn",
  bad: "pool-dot--bad",
  idle: "pool-dot--idle",
  unknown: "pool-dot--unknown",
};

export function PoolStatusDot({ variant, pulse, label }: { variant: PoolDotVariant; pulse: boolean; label: string }) {
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-variant={variant}
      className={`pool-dot ${VARIANT_CLASS[variant]}${pulse ? " pool-dot--pulse" : ""}`}
    />
  );
}
