"use client";

import type { Address } from "viem";
import { useWatches } from "@/hooks/useWatch";
import type { PositionView } from "@/lib/types";

// "Watcher advises" (task_232): what the Watcher says about this manager's positions right now, from the
// same advice it sends to Telegram. `due` — the strategy's wait is over: one button opens the recenter
// of that position, built at this moment against this moment's price. `waiting` — out of range, the
// strategy still waits; shown so the owner is not surprised by the message when it comes.
//
// Nothing renders when the manager has no watch or the service does not answer.

const span = (sec: number) => {
  const h = Math.floor(sec / 3600);
  return h < 1 ? `${Math.max(1, Math.round(sec / 60))} min` : h < 48 ? `${h} h` : `${Math.floor(h / 24)} d`;
};

export function WatchAdviceCard({
  chainId,
  manager,
  positions,
  canAct,
  onRecenter,
}: {
  chainId: number;
  manager: Address;
  positions: readonly PositionView[] | undefined;
  /** The wallet may recenter: the owner or an operator (task_248). Without it the advice stays, as text. */
  canAct: boolean;
  onRecenter: (p: PositionView) => void;
}) {
  const { data } = useWatches(chainId, manager);
  const advice = (data ?? []).filter((w) => w.status === "active").flatMap((w) => w.advice.map((a) => ({ ...a, mode: w.mode, title: w.strategy.title })));
  if (!advice.length) return null;
  const bySalt = new Map((positions ?? []).map((p) => [p.salt.toLowerCase(), p]));
  return (
    <section data-testid="watch-advice" className="rounded-[14px] border border-accent-line bg-accent-soft px-4 py-3">
      <div className="text-[10.5px] font-bold uppercase tracking-[.1em] text-accent">Watcher advises</div>
      <ul className="mt-1.5 space-y-2">
        {advice.map((a) => {
          const p = bySalt.get(a.salt.toLowerCase());
          return (
            <li key={a.salt} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-[12.5px]">
              <div className="min-w-0">
                <span className="font-semibold text-tx">{a.poolLabel || "Position"}</span>
                <span className="text-tx2">
                  {" "}
                  — out of range for {span(a.outForSec)}.{" "}
                  {a.action === "notify"
                    ? a.state === "due"
                      ? "It earns no fees until the price is back. The strategy keeps its range — the choice is yours."
                      : `The strategy lets it be for ${span(a.waitSec)} before it tells you.`
                    : a.state === "due"
                      ? a.mode === "agent"
                        ? "The strategy says recenter, and your agent has not."
                        : "The strategy says recenter."
                      : `The strategy waits ${span(a.waitSec)} before it recenters.`}
                </span>
              </div>
              {a.action === "recenter" && a.state === "due" && canAct && p && (
                <button onClick={() => onRecenter(p)} className="btn-accent shrink-0 px-3 py-1.5 text-[12px]">
                  Recenter
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
