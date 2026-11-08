"use client";

import type { Address } from "viem";
import { useStrategyBindings } from "@/hooks/useStrategyBindings";
import { useSharedBindings } from "@/hooks/useWatch";
import { mergeBindings, type ManagerBinding } from "@/lib/strategyBinding";

/**
 * Which of a manager's positions follow which Think Tank strategy (task_234): this browser's bindings
 * (task_231) together with the ones every browser sees — the owner's signed bindings and active watches.
 */
export function useManagerBindings(chainId: number, manager: Address): ManagerBinding[] {
  const { bindings } = useStrategyBindings();
  const { data: shared } = useSharedBindings(chainId, manager);
  return mergeBindings(bindings, shared ?? [], chainId, manager);
}
