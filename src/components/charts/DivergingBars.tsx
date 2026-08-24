import { Swatch } from "@/components/charts/Swatch";
import { InfoHint } from "@/components/ui/InfoHint";
import { HAIRLINE, SERIES } from "@/components/charts/tokens";
import { divergingLabel } from "@/lib/charts/aria";
import { feesVsIl } from "@/lib/charts/diverging";
import { fmtUsd } from "@/lib/format";

// Fees earned against impermanent loss, growing outward from a shared zero.
//
// The zero rule is `HAIRLINE` — a NEUTRAL grey, not either series colour. On a diverging chart the
// midpoint has to read as "nothing"; tinting it would make one side look like the baseline and the
// other like a deviation from it.
//
// The pair is accent (mint, cool) against danger (red, warm). NOT accent against warn: the validator
// puts accent/warn at CVD dE 7.6, inside the 6-8 floor band, while accent/danger clears 8.4 — and warn
// is spoken for as the out-of-range status colour. See components/charts/tokens.ts.
//
// Colour is never the only channel: each row is named in text with a Swatch beside it, and the bars
// point in opposite directions.
//
// Takes scalars and builds its own model — `feesVsIl` returns an object, and calling it in
// PositionCard's body would drop the card out of React Compiler optimisation (see SplitBar's header
// and tasks/task_037).
export function DivergingBars({
  title,
  hint,
  feesUsd,
  ilUsd,
  note,
  unattributed,
}: {
  title: string;
  hint?: string;
  feesUsd: number;
  /** SIGNED dollars vs holding the entry basket (IlDetail.deltaUsd): negative is a real loss. */
  ilUsd: number;
  note: string;
  /**
   * Why the two sides cannot be netted, or absent when they can.
   *
   * The chart's whole claim is the "net: ahead by $x" line, and that claim is only true while both
   * sides are complete. Fees put back into the position by a recenter or a reinvest are recorded
   * nowhere, so they are missing from the fee bar AND — because the entry basket is frozen at open —
   * counted as a gain on the divergence bar. The same money, subtracted from one side and added to
   * the other: the verdict is then wrong by twice it. The bars still show the order of magnitude, so
   * they stay; the sentence that adds them up goes.
   */
  unattributed?: string;
}) {
  const m = feesVsIl({ feesUsd, ilUsd });
  if (!m) return null;

  const gained = m.down.usd >= 0;
  const rows = [
    // Same wording as the figure at the top of the card, because it is the same number. Under two
    // different names it read as two different measurements.
    { label: "Earned", usd: m.up.usd, pct: m.up.pct, color: SERIES.primary, right: true },
    {
      label: gained ? "Divergence gain" : "Impermanent loss",
      usd: m.down.usd,
      pct: m.down.pct,
      color: gained ? SERIES.primary : SERIES.negative,
      // Sign drives direction, not the slot: a position that beat HODL grows the same way as its fees.
      right: gained,
    },
  ];

  return (
    <div className="mt-3">
      <div className="mb-2 flex items-center gap-1.5 text-[11px] text-tx3">
        {title}
        {hint && <InfoHint label={title} text={hint} />}
      </div>
      <div data-chart-plot role="img" aria-label={divergingLabel(m)} className="space-y-1.5">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center gap-2.5">
            <span className="inline-flex w-[124px] shrink-0 items-center gap-1.5 text-[11px] text-tx2">
              <Swatch color={r.color} />
              {r.label}
            </span>
            {/* The two halves share one dollar scale; the hairline between them is zero. */}
            <span className="relative flex h-3 flex-1 items-center">
              <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2" style={{ background: HAIRLINE }} />
              <span
                className={`absolute h-3 ${r.right ? "left-1/2 rounded-r-[4px]" : "right-1/2 rounded-l-[4px]"}`}
                style={{ width: `${r.pct / 2}%`, background: r.color }}
              />
            </span>
            <span className="num w-[76px] shrink-0 text-right text-[11.5px] text-tx2">{fmtUsd(Math.abs(r.usd))}</span>
          </div>
        ))}
      </div>
      <div className="mt-2 text-[11.5px]">
        {unattributed ? (
          <span className="text-tx3">{unattributed}</span>
        ) : (
          <span className={m.verdict === "il-ahead" ? "text-danger" : m.verdict === "even" ? "text-tx2" : "text-accent"}>
            {m.verdict === "even" ? "Net: about even" : `Net: ${m.verdict === "fees-ahead" ? "ahead" : "behind"} by `}
            {m.verdict !== "even" && <span className="num">{fmtUsd(Math.abs(m.net))}</span>}
          </span>
        )}
        <span className="text-tx3"> · {note}</span>
      </div>
    </div>
  );
}
