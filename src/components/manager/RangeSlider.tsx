"use client";

// Interactive price/tick range picker: a live-price bar (band + current-price marker, modeled on the
// Advanced position card) plus two spacing-snapped handles for lower/upper, with Min/Current/Max price
// + tick readouts. Shared by Recenter and the Volatile allocate Advanced view.

import { fmtPrice } from "@/lib/format";

const snap = (t: number, s: number) => Math.round(t / s) * s;
const clampPct = (n: number) => Math.max(0, Math.min(100, n));

export function RangeSlider({
  curTick,
  tickSpacing,
  lower,
  upper,
  onLower,
  onUpper,
  priceAt,
  domainHalf,
}: {
  curTick: number;
  tickSpacing: number;
  lower: number;
  upper: number;
  onLower: (v: number) => void;
  onUpper: (v: number) => void;
  priceAt: (tick: number) => number; // decimal-aware token1-per-token0 price at a tick
  domainHalf: number; // half-width (in ticks) of the slider domain around the live tick
}) {
  const s = tickSpacing;
  const dMin = snap(curTick - domainHalf, s);
  const dMax = snap(curTick + domainHalf, s);
  const pct = (tick: number) => clampPct(((tick - dMin) / (dMax - dMin || 1)) * 100);
  const inRange = curTick >= lower && curTick < upper;

  return (
    <div>
      <div className="mb-3 flex items-center justify-between text-[11px] text-tx3">
        <span>Price range</span>
        <span className={inRange ? "text-accent" : "text-warn"}>{inRange ? "covers live price" : "live price outside"}</span>
      </div>
      <div className="relative mx-0.5 h-2 rounded-[5px] bg-s3">
        <div
          className={`absolute inset-y-0 rounded-[5px] border ${inRange ? "border-accent-line bg-accent-soft" : "border-[rgba(255,199,107,.30)] bg-[rgba(255,199,107,.12)]"}`}
          style={{ left: `${pct(lower)}%`, width: `${Math.max(0, pct(upper) - pct(lower))}%` }}
        />
        <div
          className="absolute -inset-y-1 w-0.5 rounded-[2px]"
          style={{ left: `${pct(curTick)}%`, background: inRange ? "#34E3AC" : "#FFC76B", boxShadow: `0 0 6px ${inRange ? "#34E3AC" : "#FFC76B"}` }}
        />
      </div>
      <div className="mt-3 flex justify-between">
        <Readout label="Min" price={fmtPrice(priceAt(lower))} tick={lower} />
        <Readout label="Current" price={fmtPrice(priceAt(curTick))} tick={curTick} accent center />
        <Readout label="Max" price={fmtPrice(priceAt(upper))} tick={upper} right />
      </div>
      <div className="mt-4 space-y-3">
        <Handle label="Lower" value={lower} min={dMin} max={upper - s} step={s} onChange={(v) => onLower(Math.min(v, upper - s))} />
        <Handle label="Upper" value={upper} min={lower + s} max={dMax} step={s} onChange={(v) => onUpper(Math.max(v, lower + s))} />
      </div>
    </div>
  );
}

function Handle({ label, value, min, max, step, onChange }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void }) {
  return (
    <div className="flex items-center gap-3">
      <span className="w-12 text-[11px] text-tx3">{label}</span>
      <input
        type="range"
        data-testid={`range-${label.toLowerCase()}`}
        min={min}
        max={max}
        step={step}
        value={Math.min(Math.max(value, min), max)}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-1.5 flex-1 cursor-pointer accent-accent"
      />
      <span className="num w-16 text-right text-[11px] text-tx2">{value}</span>
    </div>
  );
}

function Readout({ label, price, tick, accent, center, right }: { label: string; price: string; tick: number; accent?: boolean; center?: boolean; right?: boolean }) {
  return (
    <div className={center ? "text-center" : right ? "text-right" : ""}>
      <div className={`text-[10px] ${accent ? "text-accent" : "text-tx3"}`}>{label}</div>
      <div className={`num text-[12px] ${accent ? "font-semibold text-accent" : ""}`}>{price}</div>
      <div className="num text-[9.5px] text-tx3" data-testid={`range-tick-${label.toLowerCase()}`}>{tick}</div>
    </div>
  );
}
