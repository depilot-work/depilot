import { SERIES } from "@/components/charts/tokens";
import { fmtUsd } from "@/lib/format";
import type { ColumnSeries } from "@/lib/charts/poolFees";

// Daily columns for a short series (a fortnight of pool fees).
//
// ONE hue for every column, with only the most recent in the full-strength accent — the stat-tile
// sparkline contract. Not a value ramp: shading darker-where-taller would encode bar length twice and
// burn the only free channel on information the height already carries.
//
// Width is capped at 14 x 24 + 13 x 2 = 362px, the natural maximum at the 24px mark cap. The panel's
// leftover space is not stretched bar — it holds the direct labels and the date range.
//
// The hover target is the whole slot, not the bar: a quiet day's bar is a couple of pixels tall, and a
// tooltip you cannot land on is not a tooltip. Every value is also in the sr-only table, so nothing is
// gated behind hover.
export function ColumnChart({ series, height = 34 }: { series: ColumnSeries; height?: number }) {
  return (
    <div>
      <div className="flex max-w-[362px] items-end gap-[2px]" style={{ height }}>
        {series.columns.map((c) => (
          // `max-w-[24px]` is the mark-thickness cap. Without it a young pool with three days of
          // history renders three ~120px slabs: the slot is `flex-1`, so fewer columns means fatter
          // ones. Capped, three days read as three columns with the leftover left as air, and a full
          // fortnight still fills the 362px exactly (14 x 24 + 13 x 2).
          <div key={c.date} className="flex h-full max-w-[24px] flex-1 items-end" title={`${c.label} · ${fmtUsd(c.value)}`}>
            {c.pct > 0 && (
              // Square at the baseline, rounded at the data end. minHeight keeps a real-but-tiny day
              // from rounding away to nothing, which would read as a day with no fees.
              <div
                className="w-full rounded-t-[4px]"
                style={{ height: `${c.pct}%`, minHeight: 2, background: c.isLast ? SERIES.primary : SERIES.primaryMuted }}
              />
            )}
          </div>
        ))}
      </div>
      {/* The zero baseline. Days with no fees draw no bar, so this hairline IS their value. */}
      <div className="mt-px h-px max-w-[362px] bg-line" />
    </div>
  );
}

/**
 * The table twin. Every column's value, reachable without hover and without sight.
 * `sr-only` rather than a toggle: the visible chart plus the direct labels are the sighted path.
 */
export function ColumnTable({ series, caption, unit = "$" }: { series: ColumnSeries; caption: string; unit?: string }) {
  return (
    <table className="sr-only">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Date</th>
          <th scope="col">Fees ({unit})</th>
        </tr>
      </thead>
      <tbody>
        {series.columns.map((c) => (
          <tr key={c.date}>
            <th scope="row">{c.label}</th>
            <td>{c.value.toFixed(2)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
