// Which positions a Think Tank strategy runs, as this browser knows it (task_231, stage 4).
//
// The owner's decision (2026-11-07): a strategy is bound to POSITIONS, not to a manager — the owner may
// open other positions on the same manager, in other pools or in the strategy's own. When the user
// runs a strategy by hand in this app, the binding lives in localStorage; when an agent runs it, the
// agent keeps it in its own autopilot.json (`managers[].scope`, mcp-lp 1.7). Both use the same record,
// so either can be moved later to a shared place (an oracle table or an on-chain registry).
//
// A recenter keeps a position's salt (VolatileLPManager `_positions[p.salt]`), so a binding by salt
// stays true across recenters. Pure: the storage is passed in, and every read survives a missing,
// blocked or corrupted store.

import type { SharedBinding } from "@/lib/watch";

export const BINDINGS_KEY = "unisafe.strategyBindings.v1";
const MAX_BINDINGS = 500;

export type StrategyBinding = {
  chainId: number;
  manager: string;
  poolId: string;
  salt: string;
  /** The strategy's slug, as /strategies/<slug>. */
  strategy: string;
  title: string;
  version: string | null;
  /** ms since epoch — when the allocate that made it was confirmed. */
  at: number;
};

const lc = (s: string) => s.toLowerCase();
const HEX32 = /^0x[0-9a-f]{64}$/;
const ADDR = /^0x[0-9a-f]{40}$/;

function valid(b: unknown): b is StrategyBinding {
  if (!b || typeof b !== "object") return false;
  const x = b as Record<string, unknown>;
  return (
    Number.isInteger(x.chainId) &&
    typeof x.manager === "string" &&
    ADDR.test(x.manager) &&
    typeof x.poolId === "string" &&
    HEX32.test(x.poolId) &&
    typeof x.salt === "string" &&
    HEX32.test(x.salt) &&
    typeof x.strategy === "string" &&
    /^[a-zA-Z0-9_-]{1,200}$/.test(x.strategy) &&
    typeof x.title === "string" &&
    (x.version === null || typeof x.version === "string") &&
    typeof x.at === "number"
  );
}

export function parseBindings(raw: string | null | undefined): StrategyBinding[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter(valid) : [];
  } catch {
    return [];
  }
}

const sameSlot = (a: StrategyBinding, b: Pick<StrategyBinding, "chainId" | "manager" | "salt">) =>
  a.chainId === b.chainId && lc(a.manager) === lc(b.manager) && lc(a.salt) === lc(b.salt);

/** Add (or re-point) bindings; one position follows one strategy, the newest wins. */
export function withBindings(list: readonly StrategyBinding[], add: readonly StrategyBinding[]): StrategyBinding[] {
  const norm = add.map((b) => ({ ...b, manager: lc(b.manager), poolId: lc(b.poolId), salt: lc(b.salt) })).filter(valid);
  const kept = list.filter((b) => !norm.some((n) => sameSlot(b, n)));
  return [...kept, ...norm].slice(-MAX_BINDINGS);
}

/** Drop every binding of `strategy` on a manager (the banner's ×). */
export function withoutStrategy(list: readonly StrategyBinding[], chainId: number, manager: string, strategy: string): StrategyBinding[] {
  return list.filter((b) => !(b.chainId === chainId && lc(b.manager) === lc(manager) && b.strategy === strategy));
}

export function bindingsFor(list: readonly StrategyBinding[], chainId: number, manager: string): StrategyBinding[] {
  return list.filter((b) => b.chainId === chainId && lc(b.manager) === lc(manager));
}

/** The strategy a manager's page should show without ?strategy — the most recently bound one. */
export function boundStrategy(list: readonly StrategyBinding[], chainId: number, manager: string): string | undefined {
  return bindingsFor(list, chainId, manager).sort((a, b) => b.at - a.at)[0]?.strategy;
}

type Store = Pick<Storage, "getItem" | "setItem">;

export function readBindings(store: Store | undefined): StrategyBinding[] {
  try {
    return parseBindings(store?.getItem(BINDINGS_KEY));
  } catch {
    return [];
  }
}

export function writeBindings(store: Store | undefined, list: readonly StrategyBinding[]): boolean {
  try {
    store?.setItem(BINDINGS_KEY, JSON.stringify(list));
    return !!store;
  } catch {
    return false;
  }
}

/**
 * This browser's bindings of a manager together with the shared ones (task_234: signed by the owner, or
 * an active watch — served to every browser). One position follows one strategy: the newer statement
 * wins. Each binding says whether every browser sees it.
 */
export type ManagerBinding = StrategyBinding & { shared: boolean };

export function mergeBindings(local: readonly StrategyBinding[], shared: readonly SharedBinding[], chainId: number, manager: string): ManagerBinding[] {
  const out = new Map<string, ManagerBinding>();
  for (const b of bindingsFor(local, chainId, manager)) out.set(lc(b.salt), { ...b, shared: false });
  for (const x of shared) {
    const b: ManagerBinding = {
      chainId,
      manager: lc(manager),
      poolId: lc(x.poolId),
      salt: lc(x.salt),
      strategy: x.strategy.replace(/^think-tank\//, ""),
      title: x.title,
      version: x.version || null,
      at: x.at * 1000,
      shared: true,
    };
    if (!valid(b)) continue;
    const mine = out.get(b.salt);
    // The same statement in both places is shared; a different, newer local one is not yet.
    if (!mine || mine.strategy === b.strategy || mine.at <= b.at) out.set(b.salt, mine && mine.strategy === b.strategy ? { ...mine, shared: true } : b);
  }
  return [...out.values()];
}

/** The strategy a manager's page should show without ?strategy — the most recently bound one. */
export function newestStrategy(list: readonly StrategyBinding[]): string | undefined {
  return [...list].sort((a, b) => b.at - a.at)[0]?.strategy;
}
