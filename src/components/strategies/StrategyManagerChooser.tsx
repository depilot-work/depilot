"use client";

import Link from "next/link";
import { Modal } from "@/components/ui/Modal";
import { ChainIcon } from "@/components/ChainIcon";
import { shortAddr } from "@/lib/format";
import { chainName } from "@/lib/strategyView";
import type { StrategyManagerMatch, StrategyTemplate } from "@/lib/strategyTemplate";

// /app?strategy=<slug> when the wallet already owns a manager that holds the strategy's pool (task_229):
// run the strategy on it, or create a new manager for it. Shown before the create wizard, never instead
// of it — "Create a new manager" leads to the same prefilled wizard as when nothing matches.
export function StrategyManagerChooser({
  template,
  matches,
  onStrategyChain,
  switching,
  onCreate,
  onClose,
}: {
  template: StrategyTemplate;
  matches: StrategyManagerMatch[];
  onStrategyChain: boolean;
  switching: boolean;
  onCreate: () => void;
  onClose: () => void;
}) {
  const one = matches.length === 1;
  return (
    <Modal open onClose={onClose}>
      <div data-testid="strategy-chooser">
        <div className="sticky top-0 z-10 flex items-center justify-between rounded-t-[22px] border-b border-line bg-s1 px-6 py-4">
          <h2 className="font-display text-[17px] font-semibold">Use this strategy</h2>
          <button onClick={onClose} className="text-[20px] text-tx3 hover:text-tx" aria-label="Close">
            ×
          </button>
        </div>
        <div className="space-y-4 px-6 py-5">
          <div>
            <div className="text-[10.5px] font-bold uppercase tracking-[.1em] text-accent">
              Strategy · Depilot Think Tank
            </div>
            <div className="mt-0.5 text-[14px] font-semibold leading-snug">{template.title}</div>
          </div>
          <p className="text-[13px] leading-relaxed text-tx2">
            {one ? "You already own a manager" : `You already own ${matches.length} managers`} on{" "}
            {chainName(template.chainId)} with the strategy&apos;s pool. Run the strategy on{" "}
            {one ? "it" : "one of them"}, or create a new manager just for it.
          </p>
          <ul className="space-y-2.5">
            {matches.map((m) => {
              const others = m.pools.filter((p) => !p.strategy);
              return (
                <li
                  key={m.manager}
                  className="flex flex-col gap-3 rounded-[14px] border border-line2 bg-s2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <ChainIcon id={template.chainId} size={14} />
                      <span className="truncate text-[13.5px] font-semibold">{m.name || "Unnamed manager"}</span>
                      <span className="shrink-0 font-mono text-[11.5px] text-tx3">{shortAddr(m.manager)}</span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      {m.pools
                        .filter((p) => p.strategy)
                        .map((p, i) => (
                          <span
                            key={i}
                            className="rounded-full border border-accent-line bg-accent-soft px-2 py-0.5 text-[11px] font-semibold text-accent"
                          >
                            {p.label} · Strategy
                          </span>
                        ))}
                      {others.length > 0 && (
                        <span className="text-[11.5px] text-tx3" title={others.map((p) => p.label).join(", ")}>
                          + {others.length} other pool{others.length === 1 ? "" : "s"}
                        </span>
                      )}
                    </div>
                  </div>
                  <Link
                    href={`/manager/${template.chainId}/${m.manager}/allocate?strategy=${template.slug}`}
                    className="btn-accent shrink-0 self-start px-3.5 py-2 text-[12.5px] sm:self-auto"
                  >
                    Use this manager
                  </Link>
                </li>
              );
            })}
          </ul>
          <p className="text-[12px] leading-relaxed text-tx3">
            What the manager already holds stays as it is: the strategy guides the placement you make in its pool, and
            other pools and positions are yours to run as before.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line px-6 py-4">
          <button className="btn-soft px-3.5 py-2 text-[12.5px]" disabled={switching} onClick={onCreate}>
            {onStrategyChain
              ? "Create a new manager"
              : switching
                ? "Switching…"
                : `Switch to ${chainName(template.chainId)} and create new`}
          </button>
        </div>
      </div>
    </Modal>
  );
}
