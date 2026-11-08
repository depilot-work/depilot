import { createHash } from "node:crypto";
import { THINK_TANK_SHELF_URL_DEFAULT } from "@config/thinkTank";
import { parseFeed } from "@/lib/data/thinkTank";
import { offerBlocker, parseManagerTemplate, strategySlug } from "@/lib/strategyTemplate";

/**
 * What the Watcher needs to know about a Think Tank strategy (task_232): when its rules call for an
 * action. Read from the factory the way the agent installs it (mcp/thinkTank.ts): the shelf entry, then
 * the agent strategy (`strategy.json` + `STRATEGY.md`), refused unless the pair hashes to the shelf's
 * sha256, and the manager template for the strategy's pools.
 *
 * Only the `out_of_range` signal is read — the one rule every strategy the factory ships has, and the one
 * whose verdict needs nothing but the position's range and the pool's price. A strategy without it (or
 * without `recenter` among its actions) is watched for nothing, so it is refused at subscribe time
 * rather than accepted and kept silent.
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
  /** Out of range this long ⇒ the strategy recenters. */
  dwellSec: number;
  /** Back inside by this share of the width before "out of range" is over (0 ⇒ the first tick inside). */
  hysteresisFrac: number;
};

export class WatchStrategyError extends Error {}

type Fetch = typeof fetch;

async function get(fetchFn: Fetch, url: string, what: string): Promise<Response> {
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

export async function loadWatchStrategy(id: string, opts: { fetchFn?: Fetch; shelfUrl?: string; now?: number } = {}): Promise<WatchStrategy> {
  const fetchFn = opts.fetchFn ?? fetch;
  const now = opts.now ?? Date.now();
  const feed = parseFeed(await (await get(fetchFn, opts.shelfUrl ?? process.env.THINK_TANK_SHELF_URL ?? THINK_TANK_SHELF_URL_DEFAULT, "The Think Tank shelf")).json());
  if (!feed.ok) throw new WatchStrategyError(`The Think Tank shelf is unreadable: ${feed.error}`);
  const s = feed.shelf.strategies.find((x) => x.id === id);
  if (!s) throw new WatchStrategyError(`${id} is not on the Think Tank shelf`);
  const blocked = offerBlocker(s, now);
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
  if (dwellMin === undefined || !actions.includes("recenter")) {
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
    dwellSec: Math.round(dwellMin * 60),
    hysteresisFrac: Math.max(0, Math.min(0.5, param(doc, "hysteresisFrac") ?? 0)),
  };
}

/**
 * The strategies of every live watch, refreshed at most once an `ttlMs`. A strategy that stops loading
 * (the factory archived it, the network failed) keeps its last good copy: a watch the owner paid for
 * does not go silent because GitLab Pages had a bad minute.
 */
export class StrategyCache {
  private entries = new Map<string, { s: WatchStrategy; at: number }>();
  constructor(
    private load: (id: string) => Promise<WatchStrategy> = (id) => loadWatchStrategy(id),
    private ttlMs = 3_600_000,
  ) {}

  async get(id: string, now = Date.now()): Promise<WatchStrategy | undefined> {
    const e = this.entries.get(id);
    if (e && now - e.at < this.ttlMs) return e.s;
    try {
      const s = await this.load(id);
      this.entries.set(id, { s, at: now });
      return s;
    } catch (err) {
      if (e) {
        this.entries.set(id, { s: e.s, at: now });
        console.warn(`[watch] ${id}: keeping the last copy (${(err as Error).message})`);
        return e.s;
      }
      return undefined;
    }
  }

  /** Subscribe time: a fresh load, errors surfaced to the caller. */
  async fresh(id: string, now = Date.now()): Promise<WatchStrategy> {
    const s = await this.load(id);
    this.entries.set(id, { s, at: now });
    return s;
  }
}
