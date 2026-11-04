import type { PaperResult } from "@/lib/data/thinkTank";
import { RANGE_BAND, rangeBar, rangePrice } from "@/lib/strategyView";

// The paper position's range and where the price is in it: lower … price … upper. The band is the
// range; the bar around it is padding, so a price that has left the range still shows on which side.
// Out of range → the warning colour, on the band and on the label.
//
// `compact` (the Lite tile): a fixed-height block that is drawn empty when there is no range, so a
// tile without paper data is as tall as its neighbours.
export function StrategyRangeBar({ paper, compact = false }: { paper: PaperResult | null; compact?: boolean }) {
  const bar = rangeBar(paper);
  const box = compact ? "mt-3 h-[26px]" : "mt-3.5";
  if (!bar) return compact ? <div className={box} aria-hidden /> : null;
  const tone = bar.inRange ? "bg-accent" : "bg-warn";
  return (
    <div className={box}>
      <div className="relative h-1.5 rounded-full bg-s3" role="img" aria-label={`Price ${rangePrice(bar.price)}, range ${rangePrice(bar.lower)} to ${rangePrice(bar.upper)}`}>
        <div
          className={`absolute inset-y-0 rounded-full opacity-40 ${tone}`}
          style={{ left: `${RANGE_BAND.from * 100}%`, right: `${(1 - RANGE_BAND.to) * 100}%` }}
        />
        <div
          className={`absolute top-1/2 h-3 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full ${tone}`}
          style={{ left: `${bar.at * 100}%` }}
        />
      </div>
      <div className="mt-1.5 flex justify-between gap-2 whitespace-nowrap text-[10.5px] leading-[14px] text-tx3">
        <span className="num">{rangePrice(bar.lower)}</span>
        <span className={`truncate ${bar.inRange ? "text-tx2" : "font-semibold text-warn"}`}>
          {bar.inRange ? "In range" : "Out of range"} · <span className="num">{rangePrice(bar.price)}</span>
        </span>
        <span className="num">{rangePrice(bar.upper)}</span>
      </div>
    </div>
  );
}
