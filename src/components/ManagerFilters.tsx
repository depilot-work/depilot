"use client";

import { ChainIcon } from "@/components/ChainIcon";
import { chainShort } from "@config/chainMeta";
import { CHAIN_BY_ID } from "@config/chains";
import { DUST_USD, type ManagerFilters as Filters } from "@/lib/managerFilter";

// The /app list filter (task_118): one chip per chain the wallet owns managers on, and a switch that
// hides dust. Chips only appear when there is something to choose between — a single-chain wallet
// gets the switch alone.
export function ManagerFilters({
  chains,
  filters,
  onChain,
  onHideDust,
}: {
  chains: number[];
  filters: Filters;
  onChain: (chainId: number | null) => void;
  onHideDust: (hide: boolean) => void;
}) {
  // A persisted chain the wallet no longer has managers on is shown as "All" — that is how the list
  // is filtered too (see byChain).
  const active = filters.chainId !== null && chains.includes(filters.chainId) ? filters.chainId : null;
  const chip = (selected: boolean) =>
    `inline-flex items-center gap-1.5 rounded-[7px] px-2.5 py-1 text-[12px] font-semibold transition ${
      selected ? "bg-accent-soft text-accent" : "text-tx2 hover:text-tx"
    }`;

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="manager-filters">
      {chains.length > 1 && (
        <div
          role="tablist"
          aria-label="Network"
          className="inline-flex items-center gap-0.5 rounded-[9px] border border-line2 bg-s2 p-0.5"
        >
          <button role="tab" aria-selected={active === null} onClick={() => onChain(null)} className={chip(active === null)}>
            All
          </button>
          {chains.map((id) => (
            <button
              key={id}
              role="tab"
              aria-selected={active === id}
              title={CHAIN_BY_ID[id]?.name}
              onClick={() => onChain(id)}
              className={chip(active === id)}
            >
              <ChainIcon id={id} size={13} />
              {chainShort(id)}
            </button>
          ))}
        </div>
      )}
      <label className="flex cursor-pointer items-center gap-2 rounded-[9px] border border-line2 bg-s2 px-3 py-1.5 text-[12px] font-semibold text-tx2">
        <input
          type="checkbox"
          checked={filters.hideDust}
          onChange={(e) => onHideDust(e.target.checked)}
          className="accent-accent"
        />
        Hide <span className="num">&lt; ${DUST_USD}</span>
      </label>
    </div>
  );
}
