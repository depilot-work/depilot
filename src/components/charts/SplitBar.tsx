import { Swatch } from "@/components/charts/Swatch";
import { SERIES } from "@/components/charts/tokens";
import { splitLabel } from "@/lib/charts/aria";
import { valueSplit, type SplitBar as SplitBarModel } from "@/lib/charts/split";

// A 100% stacked bar for the two-token value split, with the shares spelled out beneath it.
//
// The 2px flex gap IS the surface separator — no border is drawn around either segment. A stroke would
// add ink that is not data and would fight the 4px rounded outer ends.
//
// The shares are labelled below rather than inside the segments: at 320px a 38% segment is ~110px, and
// deciding whether "38% USDT" fits inside it needs a text measurement this codebase deliberately does
// not do. Labelling below always fits, and the Swatch carries identity so the text stays in a text token.
// It carries `role="img"` + `data-chart-plot` itself rather than sitting in a ChartFrame: this bar is an
// inline chart *inside* the existing Composition panel, and a second panel header would restate a
// heading the reader already has. The attributes are the part that matters — the label from
// lib/charts/aria.ts, and the mask hook the visual harness needs since the widths follow live amounts.
//
// It takes the raw USD scalars and builds its own model, rather than taking a model built by the
// caller. That is not a style choice: `valueSplit` returns an *object*, and calling it in
// PositionCard's body with `t0.symbol` makes the React Compiler assume `t0` may be mutated, which
// breaks the manual dependency array of the `il` useMemo and drops the whole card out of compilation
// (4 x react-hooks/preserve-manual-memoization — the trap documented in tasks/task_034). String-
// returning helpers like `fmtAmount` are safe there; object-returning ones must live in the child.
export function SplitBar({ usd0, usd1, sym0, sym1 }: { usd0: number; usd1: number; sym0: string; sym1: string }) {
  const model: SplitBarModel = valueSplit(usd0, usd1, sym0, sym1);
  if (!model) return null;
  const { pct0, pct1, single } = model;
  const ariaLabel = splitLabel(model, sym0, sym1);

  return (
    <div className="mt-3">
      {/* No overflow-hidden: each segment rounds its own outer end, so nothing needs clipping. */}
      <div data-chart-plot role="img" aria-label={ariaLabel} className="flex h-2 gap-[2px]">
        {pct0 > 0 && (
          <div
            className={single ? "rounded-[4px]" : "rounded-l-[4px]"}
            style={{ width: single ? "100%" : `${pct0}%`, background: SERIES.primary }}
          />
        )}
        {pct1 > 0 && <div className={single ? "w-full rounded-[4px]" : "flex-1 rounded-r-[4px]"} style={{ background: SERIES.secondary }} />}
      </div>
      <div className="mt-2 flex items-center gap-3 text-[11px] text-tx2">
        <span className="inline-flex items-center gap-1.5">
          <Swatch color={SERIES.primary} />
          <span className="num">{pct0}%</span> {sym0}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Swatch color={SERIES.secondary} />
          <span className="num">{pct1}%</span> {sym1}
        </span>
      </div>
    </div>
  );
}
