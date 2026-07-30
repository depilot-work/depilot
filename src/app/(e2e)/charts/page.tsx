import { notFound } from "next/navigation";
import { PriceRangeBar } from "@/components/manager/PriceRangeBar";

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
    </main>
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
