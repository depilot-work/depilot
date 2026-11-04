import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  THINK_TANK_CATALOG_URL,
  THINK_TANK_HIDDEN_MS,
  THINK_TANK_REVALIDATE_SECONDS,
  THINK_TANK_STALE_MS,
  thinkTankShelfUrl,
} from "@config/thinkTank";

// The Think Tank strategy shelf (task_223): the factory's public `shelf.json` feed, read on the server,
// checked for shape, judged for freshness, and handed to Server Components. Stage 1 only shows it; the
// fields stages 2–5 need (`id`, `links.manager_template`, `links.agent_strategy` + sha256) are parsed
// and carried already so those stages do not have to reopen this file.
//
// What goes wrong and what happens then:
//   * unknown MAJOR schema → the feed is not shown (not a crash): a v2 may mean anything;
//   * a strategy entry that does not parse → that entry is dropped, the rest stay;
//   * fetch fails → the last good answer held in memory is served, judged on its own `generated_at`;
//   * `generated_at` older than 2 h → "stale" (tiles say "data from N h ago"), older than 24 h → "hidden".

export const SHELF_SCHEMA_MAJOR = 1;

export type ManagerType = "stable" | "volatile";
export type StageName = "paper" | "small" | "full" | (string & {});

export type PlaybookStep = { when: string; do: string };

export type ShelfPool = { pool_id: string; label: string; allocation_share: number };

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
};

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
            ? [{ pool_id: p.pool_id as string, label: str(p.label) ?? "", allocation_share: num(p.allocation_share) ?? 0 }]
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

/** Paper Fee APR before day 7 is "early": the factory flags it, the tile greys it. */
export function isEarly(s: ShelfStrategy): boolean {
  return s.stage.name === "paper" && s.stage.days < 7;
}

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

/** Up to `n` strategies for the landing row; fewer than two that qualify → none (a row of one is not a shelf). */
export function pickFeatured(strategies: ShelfStrategy[], n = 3): ShelfStrategy[] {
  const eligible = strategies.filter(isFeaturable).sort(compareStrategies);
  return eligible.length < 2 ? [] : eligible.slice(0, n);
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
const FIXTURE = join(process.cwd(), "src", "lib", "data", "__fixtures__", "think-tank-shelf.json");

function e2eShelf(now: number): ShelfResult | undefined {
  if (process.env.NEXT_PUBLIC_E2E !== "1") return undefined;
  try {
    const parsed = parseShelf(JSON.parse(readFileSync(FIXTURE, "utf8")));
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
    const res = await fetchImpl(thinkTankShelfUrl(env), {
      signal: AbortSignal.timeout(timeoutMs),
      next: { revalidate: THINK_TANK_REVALIDATE_SECONDS },
    } as RequestInit);
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}`, status: res.status };
    return { ...parseShelf(await res.json()), status: res.status };
  } catch (e) {
    const name = (e as { name?: unknown } | null)?.name;
    return { ok: false, error: typeof name === "string" && name ? name : "fetch failed" };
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
