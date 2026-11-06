"use client";

import { useSearchParams } from "next/navigation";
import type { Address } from "viem";
import { useManagerInfo } from "@/hooks/useManagerInfo";
import { useStrategyTemplate } from "@/hooks/useStrategyTemplate";
import { poolIdOf } from "@/lib/planner/allocate";
import { isStrategyPool, parseStrategyParam, type StrategyTemplate } from "@/lib/strategyTemplate";

export type ManagerStrategy =
  | { state: "none" }
  | { state: "loading"; slug: string }
  | { state: "ok"; slug: string; template: StrategyTemplate }
  | { state: "unavailable"; slug: string; reason: string };

// A manager page opened with ?strategy=<slug> (task_227): the strategy whose first placement this visit
// follows. There is no stored binding (the owner's decision of 2026-11-06) — the link carries the slug,
// the server's checked template carries everything else, and the template applies only to a manager on
// the strategy's network that holds at least one of its pools.
export function useManagerStrategy(chainId: number, manager: Address): ManagerStrategy {
  const slug = parseStrategyParam(useSearchParams().get("strategy"));
  const q = useStrategyTemplate(slug);
  const { data: info } = useManagerInfo(slug ? manager : undefined, chainId);
  if (!slug) return { state: "none" };
  if (!q.data || !info) return { state: "loading", slug };
  if (!q.data.ok) return { state: "unavailable", slug, reason: q.data.reason };
  const t = q.data.template;
  if (t.chainId !== chainId) return { state: "unavailable", slug, reason: "This manager is on another network than the strategy." };
  if (!info.pools.some((pc) => isStrategyPool(t, poolIdOf(pc.key)))) {
    return { state: "unavailable", slug, reason: "This manager does not hold the strategy's pool." };
  }
  return { state: "ok", slug, template: t };
}
