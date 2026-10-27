import { notFound } from "next/navigation";
import { PriceRangeBar } from "@/components/manager/PriceRangeBar";
import { SplitBar } from "@/components/charts/SplitBar";
import { DivergingBars } from "@/components/charts/DivergingBars";
import { feesVsIl } from "@/lib/charts/diverging";
import { StepChart } from "@/components/charts/StepChart";
import { cumulativeFeeSteps } from "@/lib/charts/steps";
import { stepsLabel } from "@/lib/charts/aria";
import { fmtDate } from "@/lib/format";
import { PoolFeesPanel } from "@/components/manager/PoolFeesPanel";
import { poolFeeColumns } from "@/lib/charts/poolFees";
import { valueSplit } from "@/lib/charts/split";

// Chart fixture gallery — the pixel coverage the position card itself cannot provide.
//
// The card's plots are driven by live prices, amounts and ticks, so `visual.spec.ts` has to mask their
// interiors (`[data-chart-plot]`) or every snapshot flakes on the next block. That keeps the plot box's
// position and size under regression but leaves what is *inside* it — the actual geometry, the thing
// task 035 found broken — covered by nothing at all.
//
// This page closes that hole: every chart, rendered against hard-coded models. No network, no clock,
// no bigints, no wallet ⇒ byte-stable output, so its baselines are meaningful in a way the live pages'
// cannot be. It doubles as the design-review surface for the whole chart set.
//
// Gated on NEXT_PUBLIC_E2E so a production build 404s it. Cases are append-only: each later chart step
// adds its own states here rather than editing existing ones, so a baseline diff always points at the
// chart that actually changed.
export default function ChartGalleryPage() {
  if (process.env.NEXT_PUBLIC_E2E !== "1") notFound();

  // Two decimal shapes, to exercise both branches of fmtPrice (4dp below 1000, grouped above).
  const stable = (tick: number) => 1.0001 ** tick; // USDC/USDT-like: prices around 1.0
  const eth = (tick: number) => 1.0001 ** tick * 10 ** 12; // ETH/USDC-like: prices around 2000

  return (
    <main className="mx-auto max-w-[1100px] px-6 py-10">
      <h1 className="font-display text-[20px] font-semibold">Chart fixtures</h1>
      <p className="mt-1 max-w-[70ch] text-[12px] text-tx3">
        Hard-coded models, no live data. Each caption states what the case is meant to prove.
      </p>

      <Section title="Price range bar">
        <Case
          label="In range, centred"
          note="Band width is the range's share of the domain; marker on the same scale."
        >
          <PriceRangeBar tickLower={-1000} tickUpper={1000} curTick={0} priceAt={stable} pair="USDC/USDT" />
        </Case>

        <Case
          label="In range, exactly at the lower bound"
          note="The task-035 regression: the marker must sit ON the band's left edge, not at 0% of the bar."
        >
          <PriceRangeBar tickLower={-1000} tickUpper={1000} curTick={-1000} priceAt={stable} pair="USDC/USDT" />
        </Case>

        <Case label="In range, one tick below the upper bound" note="Marker on the band's right edge, still in range.">
          <PriceRangeBar tickLower={-1000} tickUpper={1000} curTick={999} priceAt={stable} pair="USDC/USDT" />
        </Case>

        <Case label="Out of range, below" note="Marker is outside the band but inside the bar — visibly out, not clamped.">
          <PriceRangeBar tickLower={-1000} tickUpper={1000} curTick={-1250} priceAt={stable} pair="USDC/USDT" />
        </Case>

        <Case label="Out of range, above" note="Mirror of the case above; readouts turn amber.">
          <PriceRangeBar tickLower={-1000} tickUpper={1000} curTick={1250} priceAt={stable} pair="USDC/USDT" />
        </Case>

        <Case label="Runaway price, below (clamped)" note="Ten spans out: marker pins to the edge and a chevron says so.">
          <PriceRangeBar tickLower={-1000} tickUpper={1000} curTick={-21_000} priceAt={stable} pair="USDC/USDT" />
        </Case>

        <Case label="Runaway price, above (clamped)" note="Chevron on the right edge; the band stays drawable.">
          <PriceRangeBar tickLower={-1000} tickUpper={1000} curTick={21_000} priceAt={stable} pair="USDC/USDT" />
        </Case>

        <Case label="Live price unknown" note="sqrtPriceX96 == 0n: band drawn, no marker, Current shows an em dash.">
          <PriceRangeBar tickLower={-1000} tickUpper={1000} curTick={undefined} priceAt={stable} pair="USDC/USDT" />
        </Case>

        <Case label="Degenerate range" note="Zero-width/unset 0-0 range: the honest empty state, never an invented band.">
          <PriceRangeBar tickLower={0} tickUpper={0} curTick={0} priceAt={stable} pair="USDC/USDT" />
        </Case>

        <Case label="Wide range, four-figure prices" note="Band width matches the narrow cases — the pad fraction is constant.">
          <PriceRangeBar tickLower={-206_700} tickUpper={-194_700} curTick={-200_770} priceAt={eth} pair="ETH/USDC" />
        </Case>

        <Case label="Narrow range, four-figure prices" note="Same band width at 1/6th the span; only the marker differs.">
          <PriceRangeBar tickLower={-202_060} tickUpper={-200_060} curTick={-200_845} priceAt={eth} pair="ETH/USDC" />
        </Case>

        <Case label="One-tick range" note="The tightest drawable range; pad is floored at 1 tick.">
          <PriceRangeBar tickLower={0} tickUpper={1} curTick={0} priceAt={stable} pair="USDC/USDT" />
        </Case>
      </Section>

      <Section title="Value split bar">
        <Case label="Ordinary split" note="Two segments with a 2px surface gap; shares labelled below, never inside.">
          <SplitCase usd0={7700} usd1={4731} sym0="USDC" sym1="USDT" />
        </Case>

        <Case label="Near-even split" note="Adjacent widths must stay distinguishable by the gap alone.">
          <SplitCase usd0={500} usd1={499} sym0="USDC" sym1="USDT" />
        </Case>

        <Case label="Rounds to 100/0 — fully one-sided" note="One full-width segment and no stray 2px sliver; the price has left the range.">
          <SplitCase usd0={996} usd1={0.4} sym0="ETH" sym1="USDC" />
        </Case>

        <Case label="Fully one-sided, other way" note="Mirror: the de-emphasis hue alone, still labelled 0%/100%.">
          <SplitCase usd0={0} usd1={500} sym0="ETH" sym1="USDC" />
        </Case>

        <Case label="Lopsided but not collapsed" note="A 1% segment still renders — it is real value, not a rounding artefact.">
          <SplitCase usd0={9900} usd1={100} sym0="ETH" sym1="USDC" />
        </Case>

        <Case label="No value to split" note="Zero total: the bar does not render at all rather than drawing an empty track.">
          <SplitCase usd0={0} usd1={0} sym0="ETH" sym1="USDC" />
        </Case>
      </Section>

      <Section title="Fees vs impermanent loss">
        <Case label="Fees ahead" note="Fees are the larger magnitude, so they set the scale; net reads mint.">
          <DivCase feesUsd={42} ilUsd={-18} />
        </Case>

        <Case label="IL ahead" note="Divergence outweighs the fees: the loss bar sets the scale and net reads red.">
          <DivCase feesUsd={12} ilUsd={-55} />
        </Case>

        <Case label="About even" note="Within half a cent: says 'about even' rather than printing a signed $0.00.">
          <DivCase feesUsd={20} ilUsd={-20} />
        </Case>

        <Case label="Divergence helped" note="Positive IL: the second bar grows the same way as fees and is renamed a gain.">
          <DivCase feesUsd={10} ilUsd={4} />
        </Case>

        <Case label="No divergence yet" note="One-sided comparison; the zero hairline still marks the shared baseline.">
          <DivCase feesUsd={30} ilUsd={0} />
        </Case>

        <Case label="No fees yet" note="The mirror: a loss with nothing paying for it.">
          <DivCase feesUsd={0} ilUsd={-30} />
        </Case>

        <Case label="Nothing to compare" note="Both sides under half a cent: the chart does not render.">
          <DivCase feesUsd={0} ilUsd={0} />
        </Case>
      </Section>

      <Section title="Cumulative fees (step)">
        <Case label="Several collects" note="Step-after only: flat means 'nothing recorded', never a sloped accrual that was not measured.">
          <StepCase pts={[10, 8, 22, 6, 14]} />
        </Case>

        <Case label="Two collects" note="The minimum that is a series rather than a number.">
          <StepCase pts={[12, 30]} />
        </Case>

        <Case label="With recenters" note="Dots on the same time axis, each ringed in the surface colour so it stays legible on the line.">
          <StepCase pts={[10, 8, 22, 6, 14]} recenterAt={[1, 3]} />
        </Case>

        <Case label="Plus the unclaimed pot" note="A final step to now, so the endpoint agrees with the card's Unclaimed fees figure.">
          <StepCase pts={[10, 8, 22]} unclaimedUsd={18} />
        </Case>

        <Case label="One collect only" note="Not a trend: the chart refuses and the event list carries the number.">
          <StepCase pts={[10]} />
        </Case>
      </Section>

      <Section title="Pool fee bars (14 days)">
        <Case label="A normal fortnight" note="One hue; only the newest column is full-strength. Max and latest are the two direct labels.">
          <FeesCase fees={[180, 220, 140, 95, 310, 412, 205, 160, 240, 130, 88, 175, 260, 180]} />
        </Case>

        <Case label="With quiet days" note="A day with no fees draws no bar — the zero hairline is its value.">
          <FeesCase fees={[180, 0, 0, 95, 310, 412, 0, 160, 240, 130, 88, 175, 260, 180]} />
        </Case>

        <Case label="One outlier" note="Exactly what the chart is for: the same APR average, told honestly.">
          <FeesCase fees={[8, 6, 9, 7, 5, 980, 8, 7, 6, 9, 8, 7, 6, 8]} />
        </Case>

        <Case label="A young pool" note="Three days is three columns — no padding is invented to fill fourteen slots.">
          <FeesCase fees={[120, 90, 150]} />
        </Case>

        <Case label="All zero" note="Fourteen invisible bars would read as a failed load; say the finding and keep the zero rule.">
          <FeesCase fees={[0, 0, 0, 0, 0, 0, 0]} />
        </Case>

        <Case label="No analytics on this chain" note="The testnet case: Uniswap's analytics does not cover it. An honest sentence, not an empty plot.">
          <PoolFeesPanel chainId={1301} poolId="0x00" state={{ kind: "no-source" }} />
        </Case>

        <Case label="Still loading" note="Distinct from every other empty state.">
          <PoolFeesPanel chainId={130} poolId="0x00" state={{ kind: "loading" }} />
        </Case>

        <Case label="Pool not listed, backup off" note="Uniswap's analytics does not list the pool and The Graph (the backup, task_189) is off — the live state since 2026-10-22.">
          <PoolFeesPanel chainId={130} poolId="0x00" state={{ kind: "not-indexed", reserve: "off" }} />
        </Case>

        <Case label="Source errored" note="Uniswap's analytics did not answer. Not the same claim as 'your pool is not listed'.">
          <PoolFeesPanel chainId={130} poolId="0x00" state={{ kind: "source-error", reserve: "off" }} />
        </Case>
      </Section>
    </main>
  );
}

// Pool fee bars. Dates are fixed constants — the gallery must not read a clock.
function FeesCase({ fees }: { fees: number[] }) {
  const days = fees.map((feesUsd, i) => ({ date: T0 + i * DAY, feesUsd, volumeUsd: feesUsd * 300, tvlUsd: 250_000 }));
  const series = poolFeeColumns(days)!;
  return <PoolFeesPanel chainId={130} poolId="0xabc" state={{ kind: "ready", series }} />;
}

// Step chart fixtures. Timestamps are fixed constants — the gallery must not read a clock.
const T0 = 1_700_000_000;
const DAY = 86_400;

function StepCase({ pts, recenterAt = [], unclaimedUsd }: { pts: number[]; recenterAt?: number[]; unclaimedUsd?: number }) {
  const points = pts.map((usd, i) => ({ t: T0 + i * 2 * DAY, usd }));
  const recenters = recenterAt.map((i) => T0 + i * 2 * DAY + DAY);
  const now = T0 + pts.length * 2 * DAY;
  const model = cumulativeFeeSteps(points, { now, recenters, unclaimedUsd });
  return (
    <div className="rounded-[12px] border border-line bg-bg px-4 py-3.5">
      <div className="mb-2 text-[11px] text-tx3">Cumulative fees</div>
      {model ? (
        <StepChart model={model} ariaLabel={stepsLabel(model, { from: fmtDate(model.t0), to: fmtDate(model.t1) })} />
      ) : (
        <div className="text-[11.5px] text-tx3">(no chart — not enough recorded events)</div>
      )}
    </div>
  );
}

// The diverging bars normally sit inside the card's on-demand history block.
function DivCase({ feesUsd, ilUsd }: { feesUsd: number; ilUsd: number }) {
  return (
    <div className="rounded-[12px] border border-line bg-bg px-4 py-3.5">
      <DivergingBars title="Fees vs impermanent loss" feesUsd={feesUsd} ilUsd={ilUsd} note="excludes gas" />
      {feesVsIl({ feesUsd, ilUsd }) === null && <div className="text-[11.5px] text-tx3">(no chart — nothing to compare)</div>}
    </div>
  );
}

// The split bar normally lives inside the card's Composition panel, so the fixture supplies the same
// panel shell to keep the case looking like the real thing.
function SplitCase({ usd0, usd1, sym0, sym1 }: { usd0: number; usd1: number; sym0: string; sym1: string }) {
  return (
    <div className="rounded-[12px] border border-line bg-bg px-4 py-3.5">
      <div className="mb-2.5 text-[11px] text-tx3">Composition</div>
      <SplitBar usd0={usd0} usd1={usd1} sym0={sym0} sym1={sym1} />
      {valueSplit(usd0, usd1, sym0, sym1) === null && <div className="text-[11.5px] text-tx3">(no bar — nothing to split)</div>}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="mb-3 border-b border-line pb-2 font-display text-[15px] font-semibold">{title}</h2>
      <div className="grid gap-4 sm:grid-cols-2">{children}</div>
    </section>
  );
}

function Case({ label, note, children }: { label: string; note: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1.5">
        <div className="text-[11.5px] font-semibold text-tx2">{label}</div>
        <div className="text-[10.5px] leading-[1.4] text-tx3">{note}</div>
      </div>
      {children}
    </div>
  );
}
