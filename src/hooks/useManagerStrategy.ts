"use client";

import { useSearchParams } from "next/navigation";
import type { Address } from "viem";
import { useManagerInfo } from "@/hooks/useManagerInfo";
import { useStrategyTemplate } from "@/hooks/useStrategyTemplate";
import { poolIdOf } from "@/lib/planner/allocate";
import { isStrategyPool, parseStrategyParam, type StrategyTemplate } from "@/lib/strategyTemplate";
import { useManagerBindings } from "@/hooks/useManagerBindings";
import { newestStrategy } from "@/lib/strategyBinding";

/** Where the strategy came from: the link (?strategy=) or a binding this browser stored (task_231). */
export type StrategyOrigin = "link" | "bound";

export type ManagerStrategy =
  | { state: "none" }
  | { state: "loading"; slug: string; origin: StrategyOrigin }
  | {
      state: "ok";
      slug: string;
      origin: StrategyOrigin;
      template: StrategyTemplate;
      salts: string[];
      /** Of `salts`, the ones every browser sees (task_234); the rest live only in this browser. */
      sharedSalts: string[];
    }
  | { state: "unavailable"; slug: string; origin: StrategyOrigin; reason: string };

// A manager page opened with ?strategy=<slug> (task_227): the strategy whose first placement this visit
// follows. There is no stored binding (the owner's decision of 2026-11-06) — the link carries the slug,
// the server's checked template carries everything else, and the template applies only to a manager on
// the strategy's network that holds at least one of its pools.
//
// task_231: once an allocate by the strategy is confirmed, its positions are bound in this browser
// (lib/strategyBinding.ts), and the page shows the strategy without the link. The link wins when both
// are there.
//
// task_234: the bindings are this browser's together with the shared ones (the owner's signed bindings
// and active watches), so the strategy shows on any device and to any visitor.
export function useManagerStrategy(chainId: number, manager: Address): ManagerStrategy {
  const linked = parseStrategyParam(useSearchParams().get("strategy"));
  const bindings = useManagerBindings(chainId, manager);
  const bound = newestStrategy(bindings);
  const slug = linked ?? bound;
  const origin: StrategyOrigin = linked ? "link" : "bound";
  const q = useStrategyTemplate(slug);
  const { data: info } = useManagerInfo(slug ? manager : undefined, chainId);
  if (!slug) return { state: "none" };
  if (!q.data || !info) return { state: "loading", slug, origin };
  if (!q.data.ok) return { state: "unavailable", slug, origin, reason: q.data.reason };
  const t = q.data.template;
  if (t.chainId !== chainId) return { state: "unavailable", slug, origin, reason: "This manager is on another network than the strategy." };
  if (!info.pools.some((pc) => isStrategyPool(t, poolIdOf(pc.key)))) {
    return { state: "unavailable", slug, origin, reason: "This manager does not hold the strategy's pool." };
  }
  const mine = bindings.filter((b) => b.strategy === slug);
  return { state: "ok", slug, origin, template: t, salts: mine.map((b) => b.salt), sharedSalts: mine.filter((b) => b.shared).map((b) => b.salt) };
}
