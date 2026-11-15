import { getAddress, isAddress, type Address, type Hex } from "viem";
import type { ShelfStrategy } from "@/lib/data/thinkTank";
import type { PoolCandidate } from "@/lib/data/pools";
import { MAX_POOLS } from "@/lib/data/pools";
import { poolIdOf } from "@/lib/planner/allocate";
import { isVolatileCapable, isChainDeployed } from "@/lib/contracts";
import { ORACLE_TYPE, productFromOracleType, type Product } from "@/lib/product";
import { nameByteLength, MAX_NAME_BYTES } from "@/lib/name";
import type { PoolKey } from "@/lib/types";

// A Think Tank strategy's `manager.json` (`think-tank.manager-template/1`), checked and reduced to what
// the create wizard needs (task_225, stage 2 of the integration). Pure — the server reads the file
// (src/lib/data/thinkTankManager.ts) and the browser gets the checked result from /api/strategies/<slug>,
// never the pool key from a URL.
//
// Every check below fails CLOSED: a template that disagrees with the shelf, or asks for something this
// build cannot create, yields a reason and no button. A wrong manager is worse than none — the owner
// funds it believing it is the strategy.

export const TEMPLATE_SCHEMA_MAJOR = 1;

export type TemplatePool = {
  label: string;
  key: PoolKey;
  poolId: Hex;
  allocationShare: number | null;
  /** The factory's width for the first placement; a hint for stage 3, never encoded at creation. */
  widthTicks: number | null;
  symbol0: string;
  symbol1: string;
};

export type StrategyTemplate = {
  slug: string;
  strategyId: string;
  title: string;
  pair: string;
  version: string | null;
  chainId: number;
  product: Product;
  pools: TemplatePool[];
  operator: { required: boolean; actions: string[] };
  cardUrl: string | null;
  /** The playbook's first step ("At start"), in the factory's words — what the first placement does (task_227). */
  entry: string | null;
};

export type TemplateOutcome = { ok: true; template: StrategyTemplate } | { ok: false; reason: string };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const int = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);
const ZERO: Address = "0x0000000000000000000000000000000000000000";

/** `think-tank/foo--bar` → `foo--bar`: the URL segment of /strategies/<slug>. */
export function strategySlug(id: string): string {
  return id.replace(/^think-tank\//, "").replace(/[^a-zA-Z0-9_-]+/g, "-");
}

export function findBySlug(strategies: ShelfStrategy[], slug: string): ShelfStrategy | undefined {
  return strategies.find((s) => strategySlug(s.id) === slug);
}

/** `think-tank.manager-template/1`, `/1.3` → 1; anything else → null. */
export function templateMajor(schema: unknown): number | null {
  const m = typeof schema === "string" ? /^think-tank\.manager-template\/(\d+)(?:\.\d+)*$/.exec(schema) : null;
  return m ? Number(m[1]) : null;
}

/**
 * Why the shelf itself says not to start this strategy now — before its template is even read. Null
 * when it may be offered. `now` in ms.
 */
export function offerBlocker(s: ShelfStrategy, now: number): string | null {
  if (s.archived) return "The factory has archived this strategy and no longer offers it.";
  if (s.paper?.verdict === "stop") return "The factory has stopped this strategy's paper run.";
  const exp = s.expires_at ? Date.parse(s.expires_at) : NaN;
  if (Number.isFinite(exp) && exp <= now) return "This release has expired; the factory has not renewed it.";
  if (!s.links.manager_template) return "The factory has not published a manager template for it.";
  return null;
}

function symbolsFor(s: ShelfStrategy, key: PoolKey, label: string): [string, string] {
  const tokens = s.pools.flatMap((p) => p.tokens);
  const find = (a: Address) => tokens.find((t) => t.address.toLowerCase() === a.toLowerCase())?.symbol;
  // "WBTC/USDC fee 3000 ts 60" — the factory's label starts with the pair, in currency order.
  const fromLabel = label.split(/\s+/)[0]?.split("/") ?? [];
  return [find(key.currency0) ?? fromLabel[0] ?? "?", find(key.currency1) ?? fromLabel[1] ?? "?"];
}

/** Check a manager.json against the shelf entry it was linked from. */
export function parseManagerTemplate(raw: unknown, s: ShelfStrategy): TemplateOutcome {
  const no = (reason: string): TemplateOutcome => ({ ok: false, reason });
  if (!isObj(raw)) return no("The manager template is not a JSON object.");
  const major = templateMajor(raw.schema);
  if (major !== TEMPLATE_SCHEMA_MAJOR) return no(`Unknown manager template schema ${String(raw.schema)}.`);

  if (int(raw.chain_id) !== s.chain_id) return no("The manager template names a different network than the strategy.");
  const product = raw.manager_type === "stable" || raw.manager_type === "volatile" ? raw.manager_type : null;
  if (!product || product !== s.manager_type) return no("The manager template names a different manager type than the strategy.");
  const oracleType = int(raw.oracle_type);
  if (oracleType === null || productFromOracleType(oracleType) !== product || BigInt(oracleType) !== ORACLE_TYPE[product]) {
    return no(`Manager type ${String(raw.oracle_type)} is not one unisafe can create here.`);
  }
  if (!isChainDeployed(s.chain_id) || (product === "volatile" && !isVolatileCapable(s.chain_id))) {
    return no("unisafe cannot create this kind of manager on this network yet.");
  }
  // Stable needs a fixed range per pool at creation, which the template does not carry.
  if (product === "stable") return no("Stable strategies cannot be created from a template yet.");

  if (!Array.isArray(raw.pools) || raw.pools.length === 0) return no("The manager template lists no pools.");
  if (raw.pools.length > MAX_POOLS) return no(`The manager template lists more than ${MAX_POOLS} pools.`);
  const shelfIds = new Set(s.pools.map((p) => p.pool_id.toLowerCase()));

  const pools: TemplatePool[] = [];
  for (const p of raw.pools as unknown[]) {
    if (!isObj(p) || !isObj(p.pool_key)) return no("A pool in the manager template has no pool key.");
    const k = p.pool_key;
    const fee = int(k.fee);
    const spacing = int(k.tick_spacing);
    if (typeof k.currency0 !== "string" || typeof k.currency1 !== "string" || typeof k.hooks !== "string") {
      return no("A pool key in the manager template is incomplete.");
    }
    if (!isAddress(k.currency0, { strict: false }) || !isAddress(k.currency1, { strict: false }) || !isAddress(k.hooks, { strict: false })) {
      return no("A pool key in the manager template has an invalid address.");
    }
    if (fee === null || fee < 0 || fee > 1_000_000 || spacing === null || spacing < 1 || spacing > 32_767) {
      return no("A pool key in the manager template has an invalid fee or tick spacing.");
    }
    if (BigInt(k.currency0) >= BigInt(k.currency1)) return no("A pool key in the manager template is not in currency order.");
    // Hooked pools are OpenVolatileLPManager's (3002), which this wizard does not create.
    if (BigInt(k.hooks) !== 0n) return no("The strategy's pool has a hook; unisafe cannot create that manager from here yet.");

    const key: PoolKey = { currency0: getAddress(k.currency0), currency1: getAddress(k.currency1), fee, tickSpacing: spacing, hooks: ZERO };
    const poolId = poolIdOf(key);
    if (typeof p.pool_id !== "string" || p.pool_id.toLowerCase() !== poolId.toLowerCase()) {
      return no("A pool id in the manager template does not match its pool key.");
    }
    if (!shelfIds.has(poolId.toLowerCase())) return no("The manager template's pools differ from the strategy's.");
    if (pools.some((q) => q.poolId === poolId)) return no("The manager template lists a pool twice.");

    const label = str(p.label) ?? "";
    const [symbol0, symbol1] = symbolsFor(s, key, label);
    const share = typeof p.allocation_share === "number" && Number.isFinite(p.allocation_share) ? p.allocation_share : null;
    const width = int(p.width_ticks);
    pools.push({ label, key, poolId, allocationShare: share, widthTicks: width !== null && width > 0 ? width : null, symbol0, symbol1 });
  }
  if (pools.length !== shelfIds.size) return no("The manager template's pools differ from the strategy's.");

  const op = isObj(raw.operator) ? raw.operator : {};
  const actions = Array.isArray(op.actions) ? op.actions.filter((a): a is string => typeof a === "string") : [];

  return {
    ok: true,
    template: {
      slug: strategySlug(s.id),
      strategyId: s.id,
      title: s.title,
      pair: s.pair,
      version: s.version,
      chainId: s.chain_id,
      product,
      pools,
      operator: { required: op.required === true, actions },
      cardUrl: s.links.card,
      entry: s.playbook[0]?.do ?? null,
    },
  };
}

/** The wizard's pool candidates, in the shape discovery would have produced. */
export function templateCandidates(t: StrategyTemplate): PoolCandidate[] {
  return t.pools.map((p) => ({ poolId: p.poolId, ...p.key, symbol0: p.symbol0, symbol1: p.symbol1 }));
}

/** "WBTC/USDC Think Tank", or the bare pair when that does not fit the on-chain bytes32 name. */
export function templateName(t: StrategyTemplate): string {
  const full = `${t.pair} Think Tank`;
  if (nameByteLength(full) <= MAX_NAME_BYTES) return full;
  return nameByteLength(t.pair) <= MAX_NAME_BYTES ? t.pair : "";
}

/** Narrow a JSON body back into a template — the API's answer, read by the browser. */
export function isStrategyTemplate(v: unknown): v is StrategyTemplate {
  if (!isObj(v)) return false;
  return (
    typeof v.slug === "string" &&
    typeof v.title === "string" &&
    typeof v.chainId === "number" &&
    (v.product === "volatile" || v.product === "stable") &&
    Array.isArray(v.pools) &&
    v.pools.length > 0 &&
    v.pools.every((p) => isObj(p) && isObj(p.key) && typeof p.key.currency0 === "string" && typeof p.key.currency1 === "string") &&
    isObj(v.operator)
  );
}

// ---- step 2 of the wizard on a strategy (task_226): the strategy's pools fixed, more of the same pair allowed

const lc = (a: string) => a.toLowerCase();
const samePair = (a: { currency0: string; currency1: string }, b: { currency0: string; currency1: string }) =>
  lc(a.currency0) === lc(b.currency0) && lc(a.currency1) === lc(b.currency1);

/**
 * Is this discovered pool one of the strategy's? By pool id when discovery has one, else by pair + fee
 * + spacing — where a spacing discovery could not resolve (gateway pools carry 0) counts as a match, so
 * the strategy's own pool never shows up a second time as an "extra".
 */
export function isTemplatePool(t: StrategyTemplate, c: PoolCandidate): boolean {
  return t.pools.some((p) =>
    c.poolId
      ? lc(c.poolId) === lc(p.poolId)
      : samePair(c, p.key) && c.fee === p.key.fee && (c.tickSpacing === p.key.tickSpacing || !c.tickSpacing),
  );
}

/**
 * What step 2 lists for a strategy: its own pools first (with discovery's APR/TVL when discovery has
 * them), then every other discovered pool of the same token pair — another fee tier or spacing. Pools of
 * other pairs are not offered: the strategy's playbook is about this pair.
 */
export function strategyPoolChoices(t: StrategyTemplate, discovered: PoolCandidate[]): { own: PoolCandidate[]; extra: PoolCandidate[] } {
  const own = templateCandidates(t).map((c) => {
    const seen = discovered.find((d) => isTemplatePool({ ...t, pools: t.pools.filter((p) => p.poolId === c.poolId) }, d));
    return seen ? { ...seen, ...c } : c;
  });
  const extra = discovered.filter((d) => t.pools.some((p) => samePair(d, p.key)) && !isTemplatePool(t, d));
  return { own, extra };
}

/** `/app?strategy=…`, `/manager/…?strategy=…`: a slug as /strategies/<slug> writes it; anything else is ignored. */
export function parseStrategyParam(raw: string | null | undefined): string | undefined {
  return raw && /^[a-zA-Z0-9_-]{1,200}$/.test(raw) ? raw : undefined;
}

/**
 * The open-new range width for a pool on the strategy's first placement (task_227), in ticks: the
 * template's fixed `width_ticks`, or undefined — a volatility-sized strategy (±Nσ) keeps the app's
 * standard band, and the playbook text says how the factory would size it.
 */
export function entryWidthTicks(t: StrategyTemplate, poolId: string): number | undefined {
  return t.pools.find((p) => lc(p.poolId) === lc(poolId))?.widthTicks ?? undefined;
}

/** Is `poolId` one of the strategy's pools? */
export function isStrategyPool(t: StrategyTemplate, poolId: string): boolean {
  return t.pools.some((p) => lc(p.poolId) === lc(poolId));
}

/** A manager the wallet already owns, as `UniLens.managerConfig` reads it — enough to match a strategy. */
export type OwnedManagerConfig = {
  manager: Address;
  name: string;
  oracleType: bigint;
  managed: readonly { currency: Address; symbol: string }[];
  pools: readonly { key: PoolKey }[];
};

export type StrategyManagerMatch = {
  manager: Address;
  name: string;
  /** Every pool of the manager, the strategy's first; `strategy` marks the strategy's pools. */
  pools: { label: string; strategy: boolean }[];
};

/**
 * The wallet's managers a strategy can run on (task_229): same product, and at least one of the
 * strategy's pools already configured — the same rule the manager page's strategy banner applies, so a
 * manager offered here never opens to "The strategy does not apply here". The caller passes only
 * managers on the strategy's network.
 */
export function strategyManagerMatches(t: StrategyTemplate, owned: readonly OwnedManagerConfig[]): StrategyManagerMatch[] {
  const out: StrategyManagerMatch[] = [];
  for (const m of owned) {
    if (productFromOracleType(m.oracleType) !== t.product) continue;
    const sym = (a: Address) => m.managed.find((s) => lc(s.currency) === lc(a))?.symbol || `${a.slice(0, 6)}…`;
    const pools = m.pools.map((p) => ({
      label: `${sym(p.key.currency0)}/${sym(p.key.currency1)} ${(p.key.fee / 10000).toFixed(4).replace(/\.?0+$/, "")}%`,
      strategy: isStrategyPool(t, poolIdOf(p.key)),
    }));
    if (!pools.some((p) => p.strategy)) continue;
    pools.sort((a, b) => Number(b.strategy) - Number(a.strategy));
    out.push({ manager: m.manager, name: m.name, pools });
  }
  return out;
}
