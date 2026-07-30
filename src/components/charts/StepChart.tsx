import { AREA_WASH, SERIES, SURFACE } from "@/components/charts/tokens";
import { fmtDate, fmtUsd } from "@/lib/format";
import type { StepSeries } from "@/lib/charts/steps";

// Cumulative fees over the position's recorded collects.
//
// The one place in the chart set that needs real SVG: a step path cannot be expressed as a CSS width.
// It uses `viewBox="0 0 100 100" preserveAspectRatio="none"`, which means the box is stretched
// non-uniformly — so the path MUST carry `vector-effect="non-scaling-stroke"`, or the 2px stroke is
// squashed horizontally into a hairline.
//
// For the same reason the recenter marks are a CSS overlay rather than SVG <rect>s: a rect would be
// deformed by the same non-uniform scale, while an absolutely-positioned span at `left: {xPct}%` is
// not. Each mark carries a 2px ring in the surface colour so it stays legible where it crosses the
// line — the surface-ring rule, done with a border rather than a stroke.
export function StepChart({ model, ariaLabel, height = 52 }: { model: StepSeries; ariaLabel: string; height?: number }) {
  return (
    <div>
      <div data-chart-plot role="img" aria-label={ariaLabel} className="relative">
        {/* `overflow: visible` because the first and last steps are vertical lines AT x=0 and x=100, so
            a 2px stroke centred on the boundary would lose half its width to clipping — most visible
            when the last jump is the whole story. The stroke is chrome, not data: letting it render
            fully changes no geometry, where insetting the domain would. */}
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="block w-full"
          style={{ height, overflow: "visible" }}
          aria-hidden
          focusable="false"
        >
          <path d={model.area} fill={AREA_WASH} stroke="none" />
          <path
            d={model.path}
            fill="none"
            stroke={SERIES.primary}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {model.marks.map((m, i) => (
          <span
            key={i}
            aria-hidden
            title="Recentered"
            className="absolute bottom-0 h-2 w-2 -translate-x-1/2 translate-y-1/2 rounded-full border-2"
            style={{ left: `${m.xPct}%`, background: SERIES.secondary, borderColor: SURFACE }}
          />
        ))}
      </div>
      {/* The endpoint is the one direct label this chart gets; the dates carry the axis. */}
      <div className="mt-1.5 flex items-baseline justify-between text-[10px] text-tx3">
        <span className="num">{fmtDate(model.t0)}</span>
        <span className="num text-[11.5px] font-semibold text-accent">{fmtUsd(model.endLabel.usd)}</span>
        <span className="num">{fmtDate(model.t1)}</span>
      </div>
    </div>
  );
}
