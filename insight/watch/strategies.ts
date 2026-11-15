import { createHash } from "node:crypto";
import type { WatchStrategyAction } from "@/lib/watch";
import { THINK_TANK_SHELF_URL_DEFAULT } from "@config/thinkTank";
import { parseArchived, parseFeed, THINK_TANK_CATALOG_FEED, type ArchivedNote, type ShelfStrategy } from "@/lib/data/thinkTank";
import { offerBlocker, parseManagerTemplate, strategySlug } from "@/lib/strategyTemplate";

/**
 * What the Watcher needs to know about a Think Tank strategy (task_232): when its rules call for an
 * action. Read from the factory the way the agent installs it (mcp/thinkTank.ts): the shelf entry, then
 * the agent strategy (`strategy.json` + `STRATEGY.md`), refused unless the pair hashes to the shelf's
 * sha256, and the manager template for the strategy's pools.
 *
 * Only the `out_of_range` signal is read — the one rule every strategy the factory ships has, and the one
 * whose verdict needs nothing but the position's range and the pool's price. What the strategy does about
 * it is its `actions`: with `recenter` the Watcher calls for a recenter; with only `notify` (a static
 * strategy, task_233) it tells the owner the position is out of range — the strategy's own notice. A
 * strategy with neither is watched for nothing, so it is refused before anyone signs or pays.
 */
export type WatchStrategy = {
  id: string;
  slug: string;
  title: string;
  version: string;
  sha256: string;
  chainId: number;
  product: "stable" | "volatile";
  /** Pool ids (lowercase) of the strategy's manager template. */
  pools: string[];
  /** What the strategy does once a position has been out of range for `dwellSec`. */
  action: WatchStrategyAction;
  /** Out of range this long ⇒ the strategy acts (recenters, or notifies). */
  dwellSec: number;
  /** Back inside by this share of the width before "out of range" is over (0 ⇒ the first tick inside). */
  hysteresisFrac: number;
  /** task_266: the factory archived it; a watch already paid for keeps following the archived rules. */
  archived?: ArchivedNote;
};

export class WatchStrategyError extends Error {}

type Fetch = typeof fetch;

/** An https GET that names what failed to load — shared with the agent tools (insight/agent/strategies.ts). */
export async function get(fetchFn: Fetch, url: string, what: string): Promise<Response> {
  if (!/^https:\/\//.test(url)) throw new WatchStrategyError(`${what}: not an https URL`);
  let res: Response;
  try {
    res = await fetchFn(url, { headers: { accept: "application/json, text/plain, */*" }, signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    throw new WatchStrategyError(`${what} did not load: ${(e as Error).message}`);
  }
  if (!res.ok) throw new WatchStrategyError(`${what} did not load: HTTP ${res.status}`);
  return res;
}

/** The same hash the agent pins (mcp/strategy.ts `hashStrategy`): sha256(json ‖ 0x00 ‖ md). */
export function hashStrategy(json: Uint8Array, md: Uint8Array): string {
  return createHash("sha256").update(json).update(Buffer.from([0])).update(md).digest("hex");
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** `signals.out_of_range.params.<name>.default`, or undefined. */
function param(strategy: Record<string, unknown>, name: string): number | undefined {
  const sig = (strategy.signals as Record<string, { params?: Record<string, { default?: unknown }> }> | undefined)?.out_of_range;
  return num(sig?.params?.[name]?.default);
}

export type LoadOptions = {
  fetchFn?: Fetch;
  shelfUrl?: string;
  catalogUrl?: string;
  now?: number;
  /**
   * task_266: an id gone from the shelf is looked up in the catalogue's archive. For watches already
   * running only — a new subscription or a renewal never starts on an archived strategy.
   */
  allowArchived?: boolean;
};

export async function loadWatchStrategy(id: string, opts: LoadOptions = {}): Promise<WatchStrategy> {
  const fetchFn = opts.fetchFn ?? fetch;
  const now = opts.now ?? Date.now();
  const feed = parseFeed(await (await get(fetchFn, opts.shelfUrl ?? process.env.THINK_TANK_SHELF_URL ?? THINK_TANK_SHELF_URL_DEFAULT, "The Think Tank shelf")).json());
  if (!feed.ok) throw new WatchStrategyError(`The Think Tank shelf is unreadable: ${feed.error}`);
  let s: ShelfStrategy | undefined = feed.shelf.strategies.find((x) => x.id === id);
  if (!s && opts.allowArchived) {
    const url = opts.catalogUrl ?? THINK_TANK_CATALOG_FEED;
    s = parseArchived(await (await get(fetchFn, url, "The Think Tank catalogue")).json(), url).find((x) => x.id === id);
  }
  if (!s) throw new WatchStrategyError(`${id} is not on the Think Tank shelf`);
  // An archived strategy is never offered (offerBlocker says so), but a running watch follows its rules.
  const blocked = s.archived ? (s.links.manager_template ? null : "the factory has not published a manager template for it") : offerBlocker(s, now);
  if (blocked) throw new WatchStrategyError(`${id}: ${blocked}`);
  const url = s.links.agent_strategy;
  const want = s.links.agent_strategy_sha256?.toLowerCase();
  if (!url || !want || !url.endsWith("/strategy.json")) throw new WatchStrategyError(`${id}: the factory has not published the strategy's rules`);

  const json = new Uint8Array(await (await get(fetchFn, url, "strategy.json")).arrayBuffer());
  const md = new Uint8Array(await (await get(fetchFn, url.replace(/strategy\.json$/, "STRATEGY.md"), "STRATEGY.md")).arrayBuffer());
  const sha256 = hashStrategy(json, md);
  if (sha256 !== want) throw new WatchStrategyError(`${id}: the rules hash to ${sha256}, the shelf says ${want}`);
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(Buffer.from(json).toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new WatchStrategyError(`${id}: strategy.json is not JSON`);
  }
  if (doc.id !== id) throw new WatchStrategyError(`${id}: strategy.json says it is ${String(doc.id)}`);
  const actions = Array.isArray(doc.actions) ? doc.actions : [];
  const dwellMin = param(doc, "dwellMin");
  const action: WatchStrategyAction | undefined = actions.includes("recenter") ? "recenter" : actions.includes("notify") ? "notify" : undefined;
  if (dwellMin === undefined || !action) {
    throw new WatchStrategyError(`${id}: the strategy has no out-of-range rule the Watcher can follow`);
  }

  const tpl = parseManagerTemplate(await (await get(fetchFn, s.links.manager_template as string, "manager.json")).json(), s);
  if (!tpl.ok) throw new WatchStrategyError(`${id}: ${tpl.reason}`);
  const t = tpl.template;
  return {
    id,
    slug: strategySlug(id),
    title: s.title,
    version: t.version ?? "",
    sha256,
    chainId: t.chainId,
    product: t.product,
    pools: t.pools.map((p) => p.poolId.toLowerCase()),
    action,
    dwellSec: Math.round(dwellMin * 60),
    hysteresisFrac: Math.max(0, Math.min(0.5, param(doc, "hysteresisFrac") ?? 0)),
    ...(s.archived ? { archived: s.archived } : {}),
  };
}

/**
 * The strategies of every live watch, refreshed at most once an `ttlMs`. A strategy that stops loading
 * (the network failed) keeps its last good copy: a watch the owner paid for does not go silent because
 * GitLab Pages had a bad minute. One the factory archived is read from the catalogue's archive
 * (task_266) — the in-memory copy alone did not survive a restart, and a paid watch went silent.
 */
export class StrategyCache {
  private entries = new Map<string, { s: WatchStrategy; at: number }>();
  constructor(
    private load: (id: string, opts?: { allowArchived?: boolean }) => Promise<WatchStrategy> = (id, opts) => loadWatchStrategy(id, opts),
    private ttlMs = 3_600_000,
  ) {}

  /** For running watches: the shelf, else the archive; undefined only when neither has it. */
  async get(id: string, now = Date.now()): Promise<WatchStrategy | undefined> {
    const e = this.entries.get(id);
    if (e && now - e.at < this.ttlMs) return e.s;
    try {
      const s = await this.load(id, { allowArchived: true });
      this.entries.set(id, { s, at: now });
      return s;
    } catch (err) {
      if (e) {
        this.entries.set(id, { s: e.s, at: now });
        console.warn(`[watch] ${id}: keeping the last copy (${(err as Error).message})`);
        return e.s;
      }
      console.warn(`[watch] ${id}: not loaded, its watches are not evaluated (${(err as Error).message})`);
      return undefined;
    }
  }

  /**
   * For the app, before anyone signs: can the Watcher follow this strategy? Answers from the cache when it
   * has a copy; a refusal is remembered for `failTtlMs` so a page view does not refetch the factory.
   */
  async check(id: string, now = Date.now()): Promise<{ ok: true; s: WatchStrategy } | { ok: false; reason: string }> {
    const e = this.entries.get(id);
    // A copy the running watches read from the archive is not something to sign up for (task_266).
    if (e?.s.archived) return { ok: false, reason: `${id}: the factory has archived this strategy and no longer offers it` };
    if (e && now - e.at < this.ttlMs) return { ok: true, s: e.s };
    const f = this.failures.get(id);
    if (f && now - f.at < this.failTtlMs) return { ok: false, reason: f.reason };
    try {
      return { ok: true, s: await this.fresh(id, now) };
    } catch (err) {
      if (e && !e.s.archived) return { ok: true, s: e.s };
      const reason = err instanceof WatchStrategyError ? err.message : "The strategy could not be loaded";
      this.failures.set(id, { reason, at: now });
      return { ok: false, reason };
    }
  }
  private failures = new Map<string, { reason: string; at: number }>();
  private failTtlMs = 600_000;

  /** Subscribe time: a fresh load, errors surfaced to the caller. */
  async fresh(id: string, now = Date.now()): Promise<WatchStrategy> {
    const s = await this.load(id);
    this.entries.set(id, { s, at: now });
    this.failures.delete(id);
    return s;
  }
}
