import { ChartFrame } from "@/components/charts/ChartFrame";
import { ColumnChart, ColumnTable } from "@/components/charts/ColumnChart";
import { POSITION_HINTS } from "@/components/manager/positionHints";
import { columnsLabel } from "@/lib/charts/aria";
import type { FeesPanelState } from "@/lib/charts/poolFees";
import { fmtDate, fmtUsd } from "@/lib/format";

// The pool's daily swap fees for the last fortnight — the series the card's APR figure averages.
//
// POOL-LEVEL, and it says so twice: in the panel title and in the aria label. The card is otherwise
// wall-to-wall position-level numbers, and "fees per day" sitting among them would be read as "my
// fees". The reader's own cut is roughly this times the Pool share field below, which the hint says.
//
// The five not-ready states are deliberately distinct sentences. "This chain has no analytics source"
// is not "this pool earned nothing", and neither is "still loading" — collapsing them is how a panel
// ends up asserting zero, and "the source errored" is not "your pool is not indexed yet" — that one
// was found live on Unichain and points the reader at the wrong problem.
//
// "no-source" used to end "— the same reason APR shows a dash", and task_056 made that false: the APR
// above now falls back to Uniswap's explore data, which publishes one day of volume and no per-day
// history. So the panel is empty on a chain where the APR is not, and the sentence has to explain
// exactly that rather than blame a shared cause that no longer exists.
const EMPTY: Record<Exclude<FeesPanelState["kind"], "ready">, string> = {
  "no-source":
    "Daily fees are not indexed on this network. The APR above comes from a different source, which reports a single day of activity and no per-day history.",
  loading: "Loading daily fees…",
  "source-error": "Daily fees are temporarily unavailable — the analytics source returned an error.",
  "not-indexed": "This pool is not indexed by the analytics source yet.",
  "no-days": "No daily fee history recorded for this pool yet.",
};

export function PoolFeesPanel({ chainId, poolId, state }: { chainId: number; poolId: string; state: FeesPanelState }) {
  const title = "Pool fees · last 14 days";

  if (state.kind !== "ready") {
    return <ChartFrame title={title} hint={POSITION_HINTS.poolFees} ariaLabel={`${title}: not available.`} empty={EMPTY[state.kind]} />;
  }

  const s = state.series;
  const ariaLabel = columnsLabel({ title: "Pool swap fees per day", series: s });

  return (
    <ChartFrame
      title={title}
      hint={POSITION_HINTS.poolFees}
      ariaLabel={ariaLabel}
      aside={
        s.allZero ? undefined : (
          <>
            <span>
              max <span className="num text-tx2">{fmtUsd(s.max)}</span>
            </span>
            <span>
              latest <span className="num text-tx2">{fmtUsd(s.last)}</span>
            </span>
          </>
        )
      }
      srTable={<ColumnTable series={s} caption={ariaLabel} />}
    >
      {s.allZero ? (
        // Fourteen invisible bars would read as a chart that failed to load. Say the finding instead,
        // and keep the zero rule so the reader can see it is a real zero rather than a missing plot.
        <div>
          <div className="text-[11.5px] text-tx3">No swap fees recorded in the last {s.days} days.</div>
          <div className="mt-2 h-px max-w-[362px] bg-line" />
        </div>
      ) : (
        <ColumnChart series={s} />
      )}
      <div className="mt-2 flex max-w-[362px] items-baseline justify-between text-[10px] text-tx3">
        <span className="num">{fmtDate(s.columns[0].date)}</span>
        <span>
          pool-level ·{" "}
          <a className="hover:text-tx2" href={`/pool/${chainId}/${poolId}`}>
            view pool
          </a>
        </span>
        <span className="num">{fmtDate(s.lastDate)}</span>
      </div>
    </ChartFrame>
  );
}
