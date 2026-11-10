import { isEarly, isFeaturable, type ShelfStrategy } from "@/lib/data/thinkTank";
import { strategySlug } from "@/lib/strategyTemplate";
import type { StartItem } from "./model";

/** The shelf as the wizard sees it (task_243): featurable, unexpired strategies with a profile. */
export function startItems(strategies: ShelfStrategy[], now: number = Date.now()): StartItem[] {
  return strategies.flatMap((s) => {
    const until = s.expires_at ? Date.parse(s.expires_at) : NaN;
    if (!s.profile || !isFeaturable(s) || (Number.isFinite(until) && until < now)) return [];
    const operatorActs = s.playbook.some((p) => /recenter|rebalance|move the range/i.test(p.do) && !/^never/i.test(p.when));
    return [
      {
        id: s.id,
        slug: strategySlug(s.id),
        title: s.title,
        pair: s.pair,
        chainId: s.chain_id,
        stage: s.stage.name,
        early: isEarly(s),
        feeAprPct: s.paper?.fee_apr_pct ?? null,
        backtest: {
          returnPct: s.backtest?.return_pct ?? null,
          hodlPct: s.backtest?.hodl_pct ?? null,
          beatsHodlShare: s.backtest?.beats_hodl_share ?? null,
          worstDrawdownPct: s.backtest?.worst_drawdown_pct ?? null,
          horizon: s.backtest?.horizon ?? null,
        },
        operatorActs,
        profile: s.profile,
      },
    ];
  });
}
