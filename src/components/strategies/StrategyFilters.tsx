"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

// The one client island of /strategies (task_223). The tiles are server-rendered children; this only
// hides the ones a filter excludes, by the data-* attributes StrategyTile puts on each card. Without
// JS every strategy is simply shown — the page is complete without this file.

export type FilterOption = { value: string; label: string };
type Key = "chain" | "type" | "stage";
type Group = { key: Key; label: string; options: FilterOption[] };
/** Each tile's values, in the order of the grid — the same ones StrategyTile writes into data-*. */
export type FilterItem = Record<Key, string>;

const ALL = "";

export function StrategyFilters({
  groups,
  items,
  aside,
  children,
}: {
  groups: Group[];
  items: FilterItem[];
  /** Right end of the filter row (the Lite/Advanced switch). */
  aside?: ReactNode;
  children: ReactNode;
}) {
  const [sel, setSel] = useState<Partial<Record<Key, string>>>({});
  const grid = useRef<HTMLDivElement>(null);
  const matches = (v: Partial<Record<Key, string | undefined>>) => groups.every((g) => !sel[g.key] || v[g.key] === sel[g.key]);
  const shown = items.filter(matches).length;

  useEffect(() => {
    grid.current?.querySelectorAll<HTMLElement>("[data-strategy]").forEach((el) => {
      // Inline style, not the `hidden` attribute: the card's own `flex` utility would beat preflight's [hidden].
      el.style.display = matches({ chain: el.dataset.chain, type: el.dataset.type, stage: el.dataset.stage }) ? "" : "none";
    });
  });

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-2.5">
        <div className="flex flex-wrap gap-x-5 gap-y-2.5" role="group" aria-label="Filter strategies">
        {groups
          .filter((g) => g.options.length > 1)
          .map((g) => (
            <div key={g.key} className="flex flex-wrap items-center gap-1.5">
              <span className="mr-0.5 text-[11px] font-semibold uppercase tracking-[.1em] text-tx3">{g.label}</span>
              {[{ value: ALL, label: "All" }, ...g.options].map((o) => {
                const active = (sel[g.key] ?? ALL) === o.value;
                return (
                  <button
                    key={o.value || "all"}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSel((s) => ({ ...s, [g.key]: o.value }))}
                    className={`rounded-full border px-2.5 py-1 text-[12px] transition ${
                      active ? "border-accent-line bg-accent-soft text-accent" : "border-line2 bg-s1 text-tx2 hover:text-tx"
                    }`}
                  >
                    {o.label}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        {aside && <div className="ml-auto">{aside}</div>}
      </div>
      <div ref={grid}>{children}</div>
      {shown === 0 && (
        <p className="mt-2 rounded-[13px] border border-line bg-s1 px-4 py-4 text-[13px] text-tx2">
          No strategy matches these filters.{" "}
          <button type="button" onClick={() => setSel({})} className="text-accent underline underline-offset-2">
            Show all
          </button>
        </p>
      )}
    </div>
  );
}
