import { ChartFrame } from "@/components/charts/ChartFrame";
import { SERIES, TRACK } from "@/components/charts/tokens";
import { POSITION_HINTS } from "@/components/manager/positionHints";
import { rangeBarLabel } from "@/lib/charts/aria";
import { rangeBar } from "@/lib/charts/rangeBar";
import { fmtPrice } from "@/lib/format";

// The position's price band with the live price on it — one scale for both, from lib/charts/rangeBar.
//
// Deliberately no `inRange` prop: the model already decides that from the same ticks it draws with, so
// taking it from the caller would create a second source that can disagree with the picture. The card
// keeps its own `inRange(p)` for the header pill; this panel answers from its own geometry.

// A triangle pointing off-scale, drawn with borders so it needs no SVG and no extra element depth.
function chevron(below: boolean, color: string): React.CSSProperties {
  const edge = below ? { left: "-7px" } : { right: "-7px" };
  const point = below ? { borderRight: `5px solid ${color}` } : { borderLeft: `5px solid ${color}` };
  return { ...edge, ...point, borderTop: "4px solid transparent", borderBottom: "4px solid transparent" };
}

export function PriceRangeBar({
  tickLower,
  tickUpper,
  curTick,
  priceAt,
  pair,
}: {
  tickLower: number;
  tickUpper: number;
  /** `undefined` when the pool price is unknown — the marker is then omitted, not placed at tick 0. */
  curTick?: number;
  /** Decimal-aware token1-per-token0 price at a tick. */
  priceAt: (tick: number) => number;
  /** e.g. "USDC/USDT", for the accessible label. */
  pair: string;
}) {
  const m = rangeBar({ tickLower, tickUpper, curTick });
  const min = fmtPrice(priceAt(tickLower));
  const max = fmtPrice(priceAt(tickUpper));
  const cur = curTick !== undefined ? fmtPrice(priceAt(curTick)) : undefined;
  const label = rangeBarLabel(m, { min, cur, max, pair });

  if (!m.ok) {
    return <ChartFrame title="Price range" hint={POSITION_HINTS.priceRange} ariaLabel={label} empty="Range not available for this position." />;
  }

  // Colour is the status channel here (in range / out of range), which is why it is `accent` vs
  // `warn` rather than a series hue — and why it is never the only channel: the band's position
  // relative to the marker says the same thing, as do the readouts below.
  const c = m.inRange ? SERIES.primary : SERIES.status;

  return (
    <ChartFrame title="Price range" hint={POSITION_HINTS.priceRange} ariaLabel={label}>
      <div className="relative mx-0.5 h-1.5 rounded-[5px]" style={{ background: TRACK }}>
        <div
          className={`absolute inset-y-0 rounded-[5px] border ${
            m.inRange ? "border-accent-line bg-accent-soft" : "border-[rgba(255,199,107,.30)] bg-[rgba(255,199,107,.12)]"
          }`}
          style={{ left: `${m.lowerPct}%`, width: `${m.widthPct}%` }}
        />
        {m.curPct !== undefined && (
          // translateX(-50%) so the marker is *centred* on its value: `left` alone would offset every
          // price by the marker's own width, which is most visible exactly at the bounds.
          <div
            className="absolute -inset-y-1 w-0.5 -translate-x-1/2 rounded-[2px]"
            style={{ left: `${m.curPct}%`, background: c, boxShadow: `0 0 6px ${c}` }}
          />
        )}
        {m.curClamped && <span aria-hidden className="absolute top-1/2 -translate-y-1/2" style={chevron(m.outside === "below", c)} />}
      </div>
      <div className="mt-3 flex justify-between">
        <div>
          <div className="text-[10px] text-tx3">Min</div>
          <div className="num text-[12px]">{min}</div>
        </div>
        <div className="text-center">
          <div className={`text-[10px] ${m.inRange ? "text-accent" : "text-warn"}`}>Current</div>
          <div className={`num text-[12px] font-semibold ${m.inRange ? "text-accent" : "text-warn"}`}>{cur ?? "—"}</div>
        </div>
        <div className="text-right">
          <div className="text-[10px] text-tx3">Max</div>
          <div className="num text-[12px]">{max}</div>
        </div>
      </div>
    </ChartFrame>
  );
}
