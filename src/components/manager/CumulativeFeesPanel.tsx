import { StepChart } from "@/components/charts/StepChart";
import { InfoHint } from "@/components/ui/InfoHint";
import { POSITION_HINTS } from "@/components/manager/positionHints";
import { stepsLabel } from "@/lib/charts/aria";
import { feeEventsUsd } from "@/lib/charts/feeEvents";
import { cumulativeFeeSteps } from "@/lib/charts/steps";
import { fmtDate } from "@/lib/format";
import type { HistoryEvent } from "@/lib/data/positionHistory";

// Cumulative fees for a position, from its on-demand event log.
//
// Renders nothing at all below two recorded collects: one collect is a number, and the event list right
// below already states it. A chart of one point would be decoration that implies a trend.
//
// Builds its own models from the props, per the React Compiler rule established in task_037 — both
// `feeEventsUsd` and `cumulativeFeeSteps` return objects, so calling them in PositionCard's body would
// drop the whole card out of compilation.
export function CumulativeFeesPanel({
  events,
  dec0,
  dec1,
  price0,
  price1,
  now,
  unclaimedUsd,
}: {
  events: readonly HistoryEvent[] | undefined;
  dec0: number;
  dec1: number;
  price0?: number;
  price1?: number;
  /** Unix seconds, read once on the client — keeps this pure and SSR-safe. */
  now: number;
  unclaimedUsd?: number;
}) {
  const { points, recenters, omitted } = feeEventsUsd(events, { dec0, dec1, price0, price1 });
  const model = cumulativeFeeSteps(points, { now, recenters, unclaimedUsd });
  if (!model) return null;

  return (
    <div className="mt-3">
      <div className="mb-2 flex items-center gap-1.5 text-[11px] text-tx3">
        Cumulative fees
        <InfoHint label="Cumulative fees" text={POSITION_HINTS.cumulativeFees} />
      </div>
      <StepChart model={model} ariaLabel={stepsLabel(model, { from: fmtDate(model.t0), to: fmtDate(model.t1) })} />
      {omitted > 0 && (
        <div className="mt-1 text-[11px] text-tx3">
          {omitted} fee event{omitted === 1 ? "" : "s"} left off (no timestamp or no price).
        </div>
      )}
    </div>
  );
}
