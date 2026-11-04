import type { ShelfStrategy } from "@/lib/data/thinkTank";
import { pct, signedPct } from "@/lib/strategyView";

// What /strategies shows under a tile: the paper metrics the tile leaves out, the backtest, and the
// playbook — "when → do", in the factory's words. A native <details>, so it opens without JS.
// Until stage 2 adds /strategies/[id], the catalogue card is the only "more".
export function StrategyDetails({ s }: { s: ShelfStrategy }) {
  const p = s.paper;
  const b = s.backtest;
  const rows: [string, string][] = [
    ["Max drawdown", p ? pct(p.max_drawdown_pct, 2) : "—"],
    ["Time in range", p ? pct(p.time_in_range_pct) : "—"],
    ["Rebalances", p?.rebalances !== null && p?.rebalances !== undefined ? String(p.rebalances) : "—"],
    ["Fees earned", p ? signedPct(p.fees_pct) : "—"],
    ["Impermanent loss", p ? signedPct(p.il_pct) : "—"],
  ];
  // The catalogue carries the backtest's expectation only; the share of windows beating HODL and the
  // worst drawdown are in its evidence/backtest.json. A row with no value is left out, not printed as "—".
  const bt: [string, string][] = b
    ? (
        [
          [`Expected return${b.horizon ? ` · ${b.horizon}` : ""}`, b.return_pct],
          ["HODL", b.hodl_pct],
          ["Windows beating HODL", b.beats_hodl_share === null ? null : b.beats_hodl_share * 100],
          ["Worst drawdown", b.worst_drawdown_pct],
        ] as [string, number | null][]
      ).flatMap(([k, v]): [string, string][] => {
        if (v === null) return [];
        if (k === "Windows beating HODL") return [[k, `${Math.round(v)}%`]];
        if (k === "Worst drawdown") return [[k, pct(v, 2)]];
        return [[k, signedPct(v)]];
      })
    : [];

  return (
    <details className="group mt-3.5 border-t border-line pt-3">
      <summary className="cursor-pointer list-none text-[12px] font-semibold text-tx2 marker:hidden hover:text-tx">
        <span className="group-open:hidden">Playbook and metrics ▾</span>
        <span className="hidden group-open:inline">Hide ▴</span>
      </summary>

      <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11.5px]">
        <div className="col-span-2 text-[10.5px] font-bold uppercase tracking-[.1em] text-tx3">Paper, net of costs</div>
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-2">
            <span className="text-tx3">{k}</span>
            <span className="num text-tx">{v}</span>
          </div>
        ))}
        {bt.length > 0 && (
          <>
            <div className="col-span-2 mt-2 text-[10.5px] font-bold uppercase tracking-[.1em] text-tx3">
              Backtest{b?.holdout_days ? ` · ${b.holdout_days} days held out` : ""}
            </div>
            {bt.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-2">
                <span className="text-tx3">{k}</span>
                <span className="num text-tx">{v}</span>
              </div>
            ))}
          </>
        )}
      </div>

      {s.playbook.length > 0 && (
        <ol className="mt-3.5 space-y-2 text-[12px] leading-relaxed">
          {s.playbook.map((step, i) => (
            <li key={i}>
              <span className="font-semibold text-tx">{step.when}.</span> <span className="text-tx2">{step.do}</span>
            </li>
          ))}
        </ol>
      )}

      {s.links.card && (
        <a
          href={s.links.card}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-3.5 inline-block text-[12px] text-accent underline underline-offset-2"
        >
          Full card in the Envelop Think Tank catalogue →
        </a>
      )}
    </details>
  );
}
