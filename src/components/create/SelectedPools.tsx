"use client";

import { IntegerInput } from "@/components/ui/IntegerInput";
import { TokenGlyphStack } from "@/components/ui/TokenGlyph";
import { MAX_POOLS } from "@/lib/data/pools";
import { poolIssue, selectionKey, type SelectedPool } from "@/lib/create/selection";
import type { Product } from "@/lib/product";
import { fmtAprWindow, fmtFeePct, shortAddr } from "@/lib/format";

// The wizard's one selected-pools list, shared by every Pools tab. It replaces two separate lists —
// the discovery Set and the manual array — which the modal read one at a time, so switching tabs
// silently dropped whatever the other one held. It is also the only place the 8-pool cap is visible.
//
// Ranges are Stable's alone: a Volatile manager picks its range per allocate call, so `editable` is
// false for it and no range is shown at all.
export function SelectedPools({
  pools,
  chainId,
  product,
  editable,
  onPatch,
  onRemove,
  isLocked,
}: {
  pools: SelectedPool[];
  chainId: number;
  /** Ranges are shown for Stable only — Volatile has no range at creation. */
  product: Product;
  /** Advanced mode: the ticks become inputs. Hand-editing one freezes that pool's range. */
  editable: boolean;
  onPatch: (key: string, field: "tickLower" | "tickUpper", value: number) => void;
  onRemove: (key: string) => void;
  /** A strategy's own pools (task_225/226): tagged, and no × — without them it is not the strategy. */
  isLocked?: (key: string) => boolean;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between text-[11.5px] text-tx3">
        <span>
          Selected ({pools.length}/{MAX_POOLS})
        </span>
        {pools.length >= MAX_POOLS && <span>Max reached — remove one to swap</span>}
      </div>
      {pools.length === 0 ? (
        <div className="rounded-[11px] border border-dashed border-line2 px-3 py-2.5 text-[12px] text-tx3">
          No pools selected yet.
        </div>
      ) : (
        // Scrolls on its own past a few rows. Uncapped, every pick grew this list (up to MAX_POOLS rows)
        // and pushed the available-pools list above it out of the modal (task_186).
        <div data-testid="selected-pools" className="max-h-[min(184px,26dvh)] space-y-1.5 overflow-y-auto">
          {pools.map((p) => {
            const k = selectionKey(p);
            const showRange = product === "stable";
            // Named on the row that carries it: an unencodable pool blocks Deploy two steps later, and
            // "one of the selected pools" is not something anyone can act on.
            const issue = poolIssue(p, product);
            return (
              <div
                key={k}
                data-testid="selected-pool"
                data-pair={`${p.symbol0 ?? shortAddr(p.currency0)}/${p.symbol1 ?? shortAddr(p.currency1)}`}
                data-fee={p.fee}
                className={`flex flex-wrap items-center gap-2 rounded-[11px] border bg-bg px-3 py-2 ${
                  issue ? "border-danger" : "border-line"
                }`}
              >
                <TokenGlyphStack
                  tokens={[
                    { address: p.currency0, symbol: p.symbol0 ?? "?" },
                    { address: p.currency1, symbol: p.symbol1 ?? "?" },
                  ]}
                  chainId={chainId}
                  size={20}
                />
                <span className="text-[12.5px] font-semibold">
                  {p.symbol0 ?? shortAddr(p.currency0)}/{p.symbol1 ?? shortAddr(p.currency1)}
                </span>
                <span className="num text-[11px] text-tx3">{fmtFeePct(p.fee)}</span>
                {/* The figure the row above was chosen on, carried over from discovery — the pool set is
                    frozen at initialize, so this is the last screen where it can still inform the choice.
                    Costs nothing: SelectedPool extends PoolCandidate, which already holds both fields. */}
                {p.aprPct !== undefined && (
                  <span className="num text-[11px] text-tx3">{fmtAprWindow(p.aprPct, p.aprWindowDays)}</span>
                )}
                {showRange &&
                  (editable ? (
                    <span className="flex items-center gap-1.5">
                      <TickField label="lower" value={p.tickLower} onChange={(v) => onPatch(k, "tickLower", v)} />
                      <TickField label="upper" value={p.tickUpper} onChange={(v) => onPatch(k, "tickUpper", v)} />
                    </span>
                  ) : (
                    // Lite mode says what the range is *for*, not what it is: raw ticks are an Advanced
                    // concern, and the range here is centered on the live price automatically.
                    <span className="text-[11px] text-tx3">Range · auto</span>
                  ))}
                {isLocked?.(k) ? (
                  <span className="ml-auto rounded-full border border-accent-line bg-accent-soft px-1.5 py-px text-[10px] font-semibold text-accent">
                    Strategy
                  </span>
                ) : (
                  <button
                    className="ml-auto text-[16px] text-tx3 hover:text-danger"
                    aria-label={`Remove ${p.symbol0 ?? "pool"}/${p.symbol1 ?? ""}`}
                    onClick={() => onRemove(k)}
                  >
                    ×
                  </button>
                )}
                {issue && <div className="w-full text-[11px] text-danger">{issue}</div>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function TickField({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <label className="flex items-center gap-1 text-[10.5px] text-tx3">
      {label}
      <IntegerInput
        className="num w-[74px] rounded-[8px] border border-line2 bg-bg px-1.5 py-1 text-[11.5px] outline-none"
        aria-label={`${label} tick`}
        value={value}
        onChange={onChange}
      />
    </label>
  );
}
