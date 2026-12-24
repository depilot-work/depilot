import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  THINK_TANK_CATALOG_URL,
  THINK_TANK_HIDDEN_MS,
  THINK_TANK_REPO_RAW,
  THINK_TANK_REVALIDATE_SECONDS,
  THINK_TANK_STALE_MS,
  thinkTankShelfUrl,
} from "@config/thinkTank";

// The Envelop Think Tank strategy shelf (task_223): the factory's `shelf.json` on the catalogue's GitLab
// Pages (see config/thinkTank.ts), read on the server, checked for shape, judged for freshness, and
// handed to Server Components. Both feed shapes land in one internal model (`ShelfStrategy`):
//   * `shelf.json`  — `think-tank.shelf/1`, the default source since 2026-11-04;
//   * `catalog.json` — `{ generated_at, releases: think-tank.release/1[] }`, the catalogue's own feed and
//     the source before that; still parsed. Stage 1 only shows it; the
// fields stages 2–5 need (`id`, `links.manager_template`, `links.agent_strategy` + sha256) are parsed
// and carried already so those stages do not have to reopen this file.
//
// What goes wrong and what happens then:
//   * unknown MAJOR schema → the feed (shelf) or that release (catalogue) is not shown, not a crash;
//   * an archived release → not on the shelf (the catalogue's own Archive tab has it);
//   * a strategy entry that does not parse → that entry is dropped, the rest stay;
//   * fetch fails → the last good answer held in memory is served, judged on its own `generated_at`;
//   * `generated_at` older than 2 h → "stale" (tiles say "data from N h ago"), older than 24 h → "hidden".

export const SHELF_SCHEMA_MAJOR = 1;
export const RELEASE_SCHEMA_MAJOR = 1;
// FEE_APR_EARLY_DAYS and isEarly live in strategyView (no node:fs there), so client components can use them.
export { FEE_APR_EARLY_DAYS, isEarly } from "@/lib/strategyView";
import { isEarly } from "@/lib/strategyView";

export type ManagerType = "stable" | "volatile";
export type StageName = "paper" | "small" | "full" | (string & {});

export type PlaybookStep = { when: string; do: string };

export type PoolToken = { symbol: string; address: string };
/** `tokens` — the pool's two currencies (0x0 = native), for the real token logos; empty when the feed has none. */
export type ShelfPool = { pool_id: string; label: string; allocation_share: number; tokens: PoolToken[] };

export type ShelfStage = { name: StageName; since: string | null; days: number; horizon_days: number | null };

export type PaperResult = {
  return_pct: number | null;
  hodl_return_pct: number | null;
  fees_pct: number | null;
  fee_apr_pct: number | null;
  il_pct: number | null;
  max_drawdown_pct: number | null;
  time_in_range_pct: number | null;
  rebalances: number | null;
  in_range: boolean | null;
  price: number | null;
  price_lower: number | null;
  price_upper: number | null;
  verdict: string | null;
  updated_at: string | null;
};

export type BacktestResult = {
  horizon: string | null;
  return_pct: number | null;
  hodl_pct: number | null;
  beats_hodl_share: number | null;
  worst_drawdown_pct: number | null;
  capital_usd: number | null;
  holdout_days: number | null;
};

export type ShelfLinks = {
  card: string | null;
  /** Stage 2: pre-fills CreateManagerModal. */
  manager_template: string | null;
  /** Stage 4: `envelop/strategy.json` v1 (task_201) for the local agent, and its sha256. */
  agent_strategy: string | null;
  agent_strategy_sha256: string | null;
};

import { ENTRY_ASSETS, OBJECTIVES, RISKS, type StrategyProfile } from "@/lib/start/vocab";
export type { EntryAsset, Objective, Risk, StrategyProfile } from "@/lib/start/vocab";

export type ShelfStrategy = {
  /** Stable across versions — the key every later stage binds a manager to. */
  id: string;
  strategy: string | null;
  binding: string | null;
  version: string | null;
  title: string;
  summary: string;
  playbook: PlaybookStep[];
  chain_id: number;
  pair: string;
  fee: number | null;
  manager_type: ManagerType;
  risk_class: string | null;
  pools: ShelfPool[];
  stage: ShelfStage;
  paper: PaperResult | null;
  backtest: BacktestResult | null;
  released_at: string | null;
  expires_at: string | null;
  links: ShelfLinks;
  /** task_243: absent until the factory publishes it; a strategy without one is not offered by the wizard. */
  profile: StrategyProfile | null;
  /**
   * task_266: set only on a release read from the catalogue's archive — the factory retired it (a breached
   * drawdown limit, an expired lifetime). Never offered; shown so a link or a watch that outlived the
   * shelf still lands somewhere.
   */
  archived?: ArchivedNote;
};

export type ArchivedNote = { at: string | null; reason: string | null; detail: string | null };

export type Shelf = {
  schema: string;
  generatedAt: number;
  catalogUrl: string;
  strategies: ShelfStrategy[];
};

export type Freshness = "ok" | "stale" | "hidden";

export type ShelfResult = {
  strategies: ShelfStrategy[];
  /** Epoch ms of the feed's `generated_at`; null when there is no feed at all. */
  generatedAt: number | null;
  fresh: Freshness;
  /** Whole hours since `generatedAt` on the read clock — what "data from N h ago" prints. */
  ageHours: number | null;
  catalogUrl: string;
  /** Why there is nothing to show, for logs and the health probe. */
  error?: string;
};

// ---------------------------------------------------------------- parsing

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);

/** `think-tank.shelf/1`, `think-tank.shelf/1.2` → 1; anything else → null. */
export function schemaMajor(schema: unknown): number | null {
  const m = typeof schema === "string" ? /^think-tank\.shelf\/(\d+)(?:\.\d+)*$/.exec(schema) : null;
  return m ? Number(m[1]) : null;
}

function parsePaper(v: unknown): PaperResult | null {
  if (!isObj(v)) return null;
  return {
    return_pct: num(v.return_pct),
    hodl_return_pct: num(v.hodl_return_pct),
    fees_pct: num(v.fees_pct),
    fee_apr_pct: num(v.fee_apr_pct),
    il_pct: num(v.il_pct),
    max_drawdown_pct: num(v.max_drawdown_pct),
    time_in_range_pct: num(v.time_in_range_pct),
    rebalances: num(v.rebalances),
    in_range: bool(v.in_range),
    price: num(v.price),
    price_lower: num(v.price_lower),
    price_upper: num(v.price_upper),
    verdict: str(v.verdict),
    updated_at: str(v.updated_at),
  };
}

function parseBacktest(v: unknown): BacktestResult | null {
  if (!isObj(v)) return null;
  return {
    horizon: str(v.horizon),
    return_pct: num(v.return_pct),
    hodl_pct: num(v.hodl_pct),
    beats_hodl_share: num(v.beats_hodl_share),
    worst_drawdown_pct: num(v.worst_drawdown_pct),
    capital_usd: num(v.capital_usd),
    holdout_days: num(v.holdout_days),
  };
}

/** One strategy entry, or null when it lacks what a tile cannot be drawn without. */
const oneOf = <T extends string>(all: readonly T[], v: unknown): T | null => (all.includes(v as T) ? (v as T) : null);

/** The `profile` block (task_243), whole or nothing: a half profile would match on the half it has. */
export function parseProfile(v: unknown): StrategyProfile | null {
  if (!isObj(v)) return null;
  const risk = oneOf(RISKS, v.risk);
  const objective = Array.isArray(v.objective) ? v.objective.flatMap((o) => oneOf(OBJECTIVES, o) ?? []) : [];
  const entry = Array.isArray(v.entry_assets) ? v.entry_assets.flatMap((a) => oneOf(ENTRY_ASSETS, a) ?? []) : [];
  const why = str(v.why);
  if (!risk || !objective.length || !entry.length || !why) return null;
  const accumulates = v.accumulates === "ETH" || v.accumulates === "BTC" ? v.accumulates : null;
  if (objective.includes("accumulate") && !accumulates) return null;
  return { risk, objective, accumulates, entry_assets: entry, why };
}

export function parseStrategy(v: unknown): ShelfStrategy | null {
  if (!isObj(v)) return null;
  const id = str(v.id);
  const title = str(v.title);
  const pair = str(v.pair);
  const chainId = num(v.chain_id);
  const managerType = v.manager_type === "stable" || v.manager_type === "volatile" ? v.manager_type : null;
  const stage = isObj(v.stage) ? v.stage : null;
  const stageName = stage ? str(stage.name) : null;
  if (!id || !title || !pair || chainId === null || !managerType || !stage || !stageName) return null;

  const links = isObj(v.links) ? v.links : {};
  return {
    id,
    strategy: str(v.strategy),
    binding: str(v.binding),
    version: str(v.version),
    title,
    summary: str(v.summary) ?? "",
    playbook: Array.isArray(v.playbook)
      ? v.playbook.flatMap((s) => (isObj(s) && str(s.when) && str(s.do) ? [{ when: s.when as string, do: s.do as string }] : []))
      : [],
    chain_id: chainId,
    pair,
    fee: num(v.fee),
    manager_type: managerType,
    risk_class: str(v.risk_class),
    pools: Array.isArray(v.pools)
      ? v.pools.flatMap((p) =>
          isObj(p) && str(p.pool_id)
            ? [
                {
                  pool_id: p.pool_id as string,
                  label: str(p.label) ?? "",
                  allocation_share: num(p.allocation_share) ?? 0,
                  tokens: Array.isArray(p.tokens)
                    ? p.tokens.flatMap((t) =>
                        isObj(t) && str(t.symbol) && str(t.address) && /^0x[0-9a-fA-F]{40}$/.test(t.address as string)
                          ? [{ symbol: t.symbol as string, address: t.address as string }]
                          : [],
                      )
                    : [],
                },
              ]
            : [],
        )
      : [],
    stage: { name: stageName, since: str(stage.since), days: num(stage.days) ?? 0, horizon_days: num(stage.horizon_days) },
    paper: parsePaper(v.paper),
    backtest: parseBacktest(v.backtest),
    released_at: str(v.released_at),
    expires_at: str(v.expires_at),
    links: {
      card: str(links.card),
      manager_template: str(links.manager_template),
      agent_strategy: str(links.agent_strategy),
      agent_strategy_sha256: str(links.agent_strategy_sha256),
    },
    profile: parseProfile(v.profile),
  };
}

export type ParseOutcome = { ok: true; shelf: Shelf } | { ok: false; error: string };

/** The whole feed. Never throws: a bad feed is an `error`, a bad entry is dropped. */
export function parseShelf(raw: unknown): ParseOutcome {
  if (!isObj(raw)) return { ok: false, error: "not a JSON object" };
  const major = schemaMajor(raw.schema);
  if (major === null) return { ok: false, error: `unknown schema ${JSON.stringify(raw.schema ?? null)}` };
  if (major !== SHELF_SCHEMA_MAJOR) return { ok: false, error: `unsupported schema ${String(raw.schema)}` };
  const generatedAt = typeof raw.generated_at === "string" ? Date.parse(raw.generated_at) : NaN;
  if (!Number.isFinite(generatedAt)) return { ok: false, error: "no generated_at" };
  if (!Array.isArray(raw.strategies)) return { ok: false, error: "no strategies[]" };

  const seen = new Set<string>();
  const strategies = raw.strategies.flatMap((s) => {
    const parsed = parseStrategy(s);
    if (!parsed || seen.has(parsed.id)) return [];
    seen.add(parsed.id);
    return [parsed];
  });
  return {
    ok: true,
    shelf: { schema: raw.schema as string, generatedAt, catalogUrl: str(raw.catalog_url) ?? THINK_TANK_CATALOG_URL, strategies },
  };
}


// ---------------------------------------------------------------- catalog.json (think-tank.release/1)

/** `think-tank.release/1`, `think-tank.release/1.2` → 1; anything else → null. */
export function releaseMajor(schema: unknown): number | null {
  const m = typeof schema === "string" ? /^think-tank\.release\/(\d+)(?:\.\d+)*$/.exec(schema) : null;
  return m ? Number(m[1]) : null;
}

/** "30d" → 30. */
function horizonDays(v: unknown): number | null {
  const m = typeof v === "string" ? /^(\d+)d$/.exec(v) : null;
  return m ? Number(m[1]) : null;
}

/**
 * Fee APR the way the catalogue's dashboard computes it: fees earned so far ÷ paper days × 365.
 * Net of nothing but the pool's own fee: the gas and swaps of rebalancing are in `return_pct`.
 */
export function paperFeeApr(feesPct: number | null, days: number | null): number | null {
  if (feesPct === null || days === null || !(days > 0)) return null;
  return (feesPct * 365) / days;
}

type ReleaseContext = { generatedAt: number; siteBase: string };

/**
 * One `think-tank.release/1` record as a shelf strategy; null for foreign-major or unusable ones, and for
 * archived ones unless `archived` is asked for (task_266) — then those come back marked `archived`.
 */
export function releaseToStrategy(v: unknown, ctx: ReleaseContext, opts: { archived?: boolean } = {}): ShelfStrategy | null {
  if (!isObj(v)) return null;
  if (releaseMajor(v.schema) !== RELEASE_SCHEMA_MAJOR) return null;
  const isArchived = v.status === "archived";
  if (v.status !== "active" && !(opts.archived && isArchived)) return null;

  const envelop = isObj(v.envelop) ? v.envelop : {};
  const pools = Array.isArray(v.pools) ? v.pools.filter(isObj) : [];
  const first = pools[0];
  const symbols =
    first && Array.isArray(first.tokens) ? first.tokens.flatMap((t) => (isObj(t) && str(t.symbol) ? [t.symbol as string] : [])) : [];
  const pair = symbols.length === 2 ? symbols.join("/") : (str(first?.label)?.split(" ")[0] ?? null);
  const stage = isObj(v.stage) ? v.stage : {};
  const paper = isObj(v.paper) ? v.paper : null;
  const m = paper && isObj(paper.metrics) ? paper.metrics : null;
  const since = str(stage.since);
  const paperDays = m ? num(m.days) : null;
  const sinceMs = since ? Date.parse(since) : NaN;
  const days = paperDays ?? (Number.isFinite(sinceMs) ? Math.max(0, (ctx.generatedAt - sinceMs) / 86_400_000) : 0);
  const evidence = isObj(v.evidence) ? v.evidence : {};
  const holdout = isObj(evidence.holdout) ? evidence.holdout : {};
  const historyDays = num(holdout.history_days);
  const testShare = num(holdout.test_share);
  const path = str(v.path);
  const slug = str(v.slug);

  const strategy = parseStrategy({
    id: str(envelop.id) ?? (str(v.strategy) && str(v.binding) ? `${v.strategy as string}--${v.binding as string}` : null),
    strategy: v.strategy,
    binding: v.binding,
    version: v.version,
    title: v.title,
    summary: v.summary,
    playbook: v.playbook,
    chain_id: v.chain_id,
    pair,
    fee: first ? num(first.fee) : null,
    manager_type: v.manager_type,
    risk_class: v.risk_class,
    profile: v.profile,
    pools: pools.map((p) => ({ pool_id: p.pool_id, label: p.label, allocation_share: p.allocation_share, tokens: p.tokens })),
    stage: {
      name: stage.name,
      since,
      days,
      horizon_days: (paper ? num(paper.horizon_days) : null) ?? horizonDays(v.horizon),
    },
    paper: m
      ? {
          return_pct: m.return_pct,
          hodl_return_pct: m.hodl_return_pct,
          fees_pct: m.fees_pct,
          fee_apr_pct: paperFeeApr(num(m.fees_pct), paperDays),
          il_pct: m.il_pct,
          max_drawdown_pct: m.max_drawdown_pct,
          time_in_range_pct: m.time_in_range_pct,
          rebalances: m.rebalances,
          in_range: m.in_range,
          price: m.price,
          price_lower: m.price_lower,
          price_upper: m.price_upper,
          verdict: paper?.verdict,
          updated_at: paper?.updated_at,
        }
      : null,
    backtest: {
      horizon: v.horizon,
      return_pct: evidence.expected_return_pct,
      hodl_pct: evidence.expected_hodl_return_pct,
      beats_hodl_share: null,
      worst_drawdown_pct: null,
      capital_usd: evidence.capital_usd ?? v.capital_usd,
      holdout_days: historyDays !== null && testShare !== null ? Math.round(historyDays * testShare) : null,
    },
    released_at: v.released_at,
    expires_at: v.expires_at,
    links: {
      card: slug ? new URL(`${encodeURIComponent(slug)}.html`, ctx.siteBase).href : null,
      manager_template: path ? `${THINK_TANK_REPO_RAW}${path}/manager.json` : null,
      agent_strategy: path ? `${THINK_TANK_REPO_RAW}${path}/envelop/strategy.json` : null,
      agent_strategy_sha256: envelop.sha256,
    },
  });
  if (strategy && isArchived) {
    const a = isObj(v.archived) ? v.archived : {};
    strategy.archived = { at: str(a.at), reason: str(a.reason), detail: str(a.detail) };
  }
  return strategy;
}

/**
 * The catalogue's archived releases as strategies (task_266), one per id — the most recently released
 * when an id was archived more than once. Never throws; a bad feed is an empty list.
 */
export function parseArchived(raw: unknown, feedUrl: string = THINK_TANK_CATALOG_URL): ShelfStrategy[] {
  if (!isObj(raw) || !Array.isArray(raw.releases)) return [];
  const parsed = typeof raw.generated_at === "string" ? Date.parse(raw.generated_at) : NaN;
  const generatedAt = Number.isFinite(parsed) ? parsed : Date.now();
  let siteBase: string;
  try {
    siteBase = new URL("./", feedUrl).href;
  } catch {
    siteBase = THINK_TANK_CATALOG_URL;
  }
  const byId = new Map<string, ShelfStrategy>();
  for (const r of raw.releases) {
    if (!isObj(r) || r.status !== "archived") continue;
    const s = releaseToStrategy(r, { generatedAt, siteBase }, { archived: true });
    if (!s) continue;
    const had = byId.get(s.id);
    if (!had || (s.released_at ?? "") > (had.released_at ?? "")) byId.set(s.id, s);
  }
  return [...byId.values()];
}

/** Where the catalogue (active and archived releases) is published. */
export const THINK_TANK_CATALOG_FEED = new URL("catalog.json", THINK_TANK_CATALOG_URL).href;

/** The catalogue as a shelf. `feedUrl` locates the dashboard the card links point into. */
export function parseCatalog(raw: unknown, feedUrl: string = THINK_TANK_CATALOG_URL): ParseOutcome {
  if (!isObj(raw)) return { ok: false, error: "not a JSON object" };
  const generatedAt = typeof raw.generated_at === "string" ? Date.parse(raw.generated_at) : NaN;
  if (!Number.isFinite(generatedAt)) return { ok: false, error: "no generated_at" };
  if (!Array.isArray(raw.releases)) return { ok: false, error: "no releases[]" };
  let siteBase: string;
  try {
    siteBase = new URL("./", feedUrl).href;
  } catch {
    siteBase = THINK_TANK_CATALOG_URL;
  }
  const seen = new Set<string>();
  const strategies = raw.releases.flatMap((r) => {
    const s = releaseToStrategy(r, { generatedAt, siteBase });
    if (!s || seen.has(s.id)) return [];
    seen.add(s.id);
    return [s];
  });
  return { ok: true, shelf: { schema: "think-tank.catalog", generatedAt, catalogUrl: siteBase, strategies } };
}

/** Either feed shape: a `schema` field means the shelf contract, a `releases` list means the catalogue. */
export function parseFeed(raw: unknown, feedUrl?: string): ParseOutcome {
  if (isObj(raw) && raw.schema === undefined && Array.isArray(raw.releases)) return parseCatalog(raw, feedUrl);
  return parseShelf(raw);
}

// ---------------------------------------------------------------- freshness

/** Judged on the feed's own clock. A `generated_at` slightly in the future (clock skew) counts as fresh. */
export function shelfFreshness(generatedAt: number, now: number): Freshness {
  const age = now - generatedAt;
  if (age > THINK_TANK_HIDDEN_MS) return "hidden";
  if (age > THINK_TANK_STALE_MS) return "stale";
  return "ok";
}

/** Whole hours since the feed was generated, for "data from N h ago". */
export function shelfAgeHours(generatedAt: number, now: number): number {
  return Math.max(0, Math.floor((now - generatedAt) / 3_600_000));
}

// ---------------------------------------------------------------- selection

const STAGE_RANK: Record<string, number> = { paper: 1, small: 2, full: 3 };

/** May the landing row show it at all? Not an unknown stage, not a stopped paper run. */
export function isFeaturable(s: ShelfStrategy): boolean {
  if (!(s.stage.name in STAGE_RANK)) return false;
  return !(s.stage.name === "paper" && s.paper?.verdict === "stop");
}

const desc = (a: number | null | undefined, b: number | null | undefined) =>
  (b ?? Number.NEGATIVE_INFINITY) - (a ?? Number.NEGATIVE_INFINITY);

/** The order tiles are shown in: furthest stage, then non-early before early, then paper Fee APR, then backtest. */
export function compareStrategies(a: ShelfStrategy, b: ShelfStrategy): number {
  return (
    (STAGE_RANK[b.stage.name] ?? 0) - (STAGE_RANK[a.stage.name] ?? 0) ||
    Number(isEarly(a)) - Number(isEarly(b)) ||
    desc(a.paper?.fee_apr_pct, b.paper?.fee_apr_pct) ||
    desc(a.backtest?.return_pct, b.backtest?.return_pct) ||
    a.id.localeCompare(b.id)
  );
}

/**
 * Up to `n` strategies for the landing row (task_251: the owner wants every network on it and the row
 * never thin):
 *  1. one strategy per network — that network's best by `compareStrategies`, so a run past day 7 wins
 *     over an early one on the same network; when there are more networks than slots, the networks
 *     whose best ranks highest;
 *  2. the free slots filled from the rest — runs past day 7 first, early runs only after them (a Fee
 *     APR annualised from a day or two of paper is a big number that means little; the tile marks it);
 *  3. shown in `compareStrategies` order.
 * Never a stopped paper run or an unknown stage (`isFeaturable`). Empty only when nothing qualifies.
 */
export function pickFeatured(strategies: ShelfStrategy[], n = 4): ShelfStrategy[] {
  if (n <= 0) return [];
  const eligible = strategies.filter(isFeaturable).sort(compareStrategies);
  const leads = new Map<number, ShelfStrategy>();
  for (const s of eligible) if (!leads.has(s.chain_id)) leads.set(s.chain_id, s);
  const row = [...leads.values()].slice(0, n);
  const rest = eligible.filter((s) => !row.includes(s));
  const fill = [...rest.filter((s) => !isEarly(s)), ...rest.filter(isEarly)];
  return [...row, ...fill.slice(0, n - row.length)].sort(compareStrategies);
}

/**
 * Up to `n` other strategies for the "Related strategies" block on /strategies/<slug> (task_306): the same
 * pair first (on the same network before another), then the same network, then the rest — each group in
 * `compareStrategies` order. Never the strategy itself, never an archived one.
 */
export function pickRelated(current: ShelfStrategy, strategies: ShelfStrategy[], n = 3): ShelfStrategy[] {
  if (n <= 0) return [];
  const pair = current.pair.toUpperCase();
  const rank = (s: ShelfStrategy) => {
    const samePair = s.pair.toUpperCase() === pair;
    const sameChain = s.chain_id === current.chain_id;
    return samePair ? (sameChain ? 0 : 1) : sameChain ? 2 : 3;
  };
  return strategies
    .filter((s) => s.id !== current.id && !s.archived)
    .sort((a, b) => rank(a) - rank(b) || compareStrategies(a, b))
    .slice(0, n);
}

// ---------------------------------------------------------------- fetching

// The last good feed, on `globalThis` for the same reason as poolCache's failures: Next compiles the
// landing, /strategies and /api/health into separate chunks, each with its own copy of this module.
const LAST_KEY = Symbol.for("unisafe.thinkTankShelf");
type Holder = { last?: Shelf };
const holder: Holder = ((globalThis as Record<symbol, unknown>)[LAST_KEY] ??= {}) as Holder;

/** Test hook: forget the last good answer. */
export function resetShelfCache(): void {
  holder.last = undefined;
}

// Under NEXT_PUBLIC_E2E=1 (the visual suite's build, never production) the shelf is the fixture,
// stamped "now" so the screenshots carry no "data from N h ago" that depends on the day they run.
const FIXTURE = join(process.cwd(), "src", "lib", "data", "__fixtures__", "think-tank-shelf-live.json");

function e2eShelf(now: number): ShelfResult | undefined {
  if (process.env.NEXT_PUBLIC_E2E !== "1") return undefined;
  try {
    const parsed = parseFeed(JSON.parse(readFileSync(FIXTURE, "utf8")));
    if (!parsed.ok) return undefined;
    return { strategies: parsed.shelf.strategies, generatedAt: now, fresh: "ok", ageHours: 0, catalogUrl: parsed.shelf.catalogUrl };
  } catch {
    return undefined;
  }
}

export type GetShelfOptions = {
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
  now?: number;
  timeoutMs?: number;
};

/** Fetch, check and judge the feed once. Exported for the health probe, which must not reuse the cache. */
export async function fetchShelf(opts: GetShelfOptions = {}): Promise<ParseOutcome & { status?: number }> {
  const { fetchImpl = fetch, env = process.env, timeoutMs = 5_000 } = opts;
  try {
    const url = thinkTankShelfUrl(env);
    const res = await fetchImpl(url, {
      signal: AbortSignal.timeout(timeoutMs),
      next: { revalidate: THINK_TANK_REVALIDATE_SECONDS },
    } as RequestInit);
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}`, status: res.status };
    return { ...parseFeed(await res.json(), url), status: res.status };
  } catch (e) {
    const name = (e as { name?: unknown } | null)?.name;
    return { ok: false, error: typeof name === "string" && name ? name : "fetch failed" };
  }
}

/** The archived releases (task_266), for a link that outlived the shelf. Never throws; empty on failure. */
export async function fetchArchived(opts: Pick<GetShelfOptions, "fetchImpl" | "timeoutMs"> = {}): Promise<ShelfStrategy[]> {
  const { fetchImpl = fetch, timeoutMs = 5_000 } = opts;
  if (process.env.NEXT_PUBLIC_E2E === "1") return [];
  try {
    const res = await fetchImpl(THINK_TANK_CATALOG_FEED, {
      signal: AbortSignal.timeout(timeoutMs),
      next: { revalidate: THINK_TANK_REVALIDATE_SECONDS },
    } as RequestInit);
    return res.ok ? parseArchived(await res.json(), THINK_TANK_CATALOG_FEED) : [];
  } catch {
    return [];
  }
}

/** The shelf for a page. Never throws; `fresh: "hidden"` means "render nothing". */
export async function getShelf(opts: GetShelfOptions = {}): Promise<ShelfResult> {
  const now = opts.now ?? Date.now();
  const fixture = e2eShelf(now);
  if (fixture) return fixture;

  const got = await fetchShelf(opts);
  if (got.ok) holder.last = got.shelf;
  const shelf = got.ok ? got.shelf : holder.last;
  if (!shelf) {
    return { strategies: [], generatedAt: null, fresh: "hidden", ageHours: null, catalogUrl: THINK_TANK_CATALOG_URL, error: got.ok ? undefined : got.error };
  }
  return {
    strategies: shelf.strategies,
    generatedAt: shelf.generatedAt,
    fresh: shelfFreshness(shelf.generatedAt, now),
    ageHours: shelfAgeHours(shelf.generatedAt, now),
    catalogUrl: shelf.catalogUrl,
    ...(got.ok ? {} : { error: got.error }),
  };
}
