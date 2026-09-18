import { SUPPORTED_CHAINS } from "@config/chains";

// The /app manager list filter (task_118): a chain and a "hide dust" switch, nothing more.
//
// The two halves live in different places on purpose. `chainId` is on the row `useManagers` returns,
// so the hub filters by chain before rendering. USD value is not on the row — each `ManagerCard`
// computes its own `tvl` from `useManagerView` — so the dust decision is made by the card, which
// renders nothing when `isDust` says so. Lifting the value up would mean either a second round of
// the same reads or a back-channel from every card; neither is worth it for a "hide < $7" switch.

/** Below this a manager is dust: closed positions left a few cents, and the card only adds noise. */
export const DUST_USD = 7;

export type ManagerFilters = { chainId: number | null; hideDust: boolean };

export const DEFAULT_FILTERS: ManagerFilters = { chainId: null, hideDust: false };

export const FILTERS_STORAGE_KEY = "stablelp.appFilters";

/** Chains the wallet owns managers on, in SUPPORTED_CHAINS order — the chips to offer. */
export function chainsOf(rows: readonly { chainId: number }[]): number[] {
  const present = new Set(rows.map((r) => r.chainId));
  return SUPPORTED_CHAINS.map((c) => c.id as number).filter((id) => present.has(id));
}

/**
 * A chosen chain that is not in the data reads as "all": the choice was persisted for another
 * wallet, or the managers there were transferred away, and an empty grid with no obvious cause is
 * worse than an ignored filter.
 */
export function byChain<T extends { chainId: number }>(rows: readonly T[], chainId: number | null): T[] {
  if (chainId === null || !rows.some((r) => r.chainId === chainId)) return [...rows];
  return rows.filter((r) => r.chainId === chainId);
}

/**
 * Only a KNOWN value can be dust. `tvl` is 0 while the manager's info and positions are still
 * loading, and a lower bound (shown as "≥ $…") when some token has no USD price — hiding on either
 * would make cards blink on load or vanish for holding an unpriced token.
 */
export function isDust(
  view: { tvl: number; unpriced: readonly unknown[]; loaded: boolean },
  threshold: number = DUST_USD,
): boolean {
  return view.loaded && view.unpriced.length === 0 && view.tvl < threshold;
}

/** Whatever localStorage holds — absent, stale shape, garbage — comes back as a valid filter. */
export function parseFilters(raw: string | null): ManagerFilters {
  if (!raw) return DEFAULT_FILTERS;
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v !== "object" || v === null) return DEFAULT_FILTERS;
    const o = v as Record<string, unknown>;
    return {
      chainId: typeof o.chainId === "number" && Number.isInteger(o.chainId) ? o.chainId : null,
      hideDust: o.hideDust === true,
    };
  } catch {
    return DEFAULT_FILTERS;
  }
}
