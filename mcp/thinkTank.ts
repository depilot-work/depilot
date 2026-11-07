import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { THINK_TANK_SHELF_URL_DEFAULT } from "@config/thinkTank";
import { parseFeed, type ShelfStrategy } from "@/lib/data/thinkTank";
import { offerBlocker, parseManagerTemplate, strategySlug } from "@/lib/strategyTemplate";
import { hashStrategy, loadStrategy, StrategyError, THINK_TANK_REF, userStrategiesDir, type StrategySource } from "./strategy.js";

// Envelop Think Tank strategies for the autopilot (task_230, stage 4 of the integration).
//
// The factory publishes, per strategy on its shelf (shelf.json), an agent strategy in this package's own
// format v1 — `envelop/strategy.json` + `STRATEGY.md` — with the sha256 of the pair (the hash
// `hashStrategy` computes), and a manager template naming the pools. `strategy add think-tank/<slug>`:
//   1. reads the shelf and refuses a strategy the factory stopped, one whose release expired, or one
//      without an agent strategy;
//   2. downloads both files and refuses them unless they hash to the shelf's sha256;
//   3. loads them as the engine would (format, `requires`, manager type, chain) and checks the id;
//   4. reads and checks the manager template (the same checks the app applies), for the pools;
//   5. installs the directory under `strategies/think-tank/<slug>/` with a `source.json`.
// Nothing here runs at pass time: `run` reads the installed copy and the hash pinned in autopilot.json,
// so a factory that changes a strategy changes nothing until the owner adds it again and re-pins.

export type AddOptions = {
  ref: string;
  packageVersion: string;
  shelfUrl?: string;
  userDir?: string;
  fetchFn?: typeof fetch;
  now?: number;
};

export type Added = { ref: string; dir: string; source: StrategySource; title: string; actions: string[]; strategy: ShelfStrategy };

async function get(fetchFn: typeof fetch, url: string, what: string): Promise<Response> {
  if (!/^https:\/\//.test(url)) throw new StrategyError(`${what}: not an https URL (${url})`);
  let res: Response;
  try {
    res = await fetchFn(url, { headers: { accept: "application/json, text/plain, */*" }, signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    throw new StrategyError(`${what} did not load: ${(e as Error).message}`);
  }
  if (!res.ok) throw new StrategyError(`${what} did not load: HTTP ${res.status}`);
  return res;
}

export function shelfUrl(env: NodeJS.ProcessEnv = process.env): string {
  return env.ENVELOP_THINK_TANK_SHELF || THINK_TANK_SHELF_URL_DEFAULT;
}

export async function addThinkTankStrategy(opts: AddOptions): Promise<Added> {
  const { ref, packageVersion } = opts;
  if (!THINK_TANK_REF.test(ref)) throw new StrategyError(`expected think-tank/<slug>, as on unisafe.envelop.is/strategies/<slug>; got ${ref}`);
  const fetchFn = opts.fetchFn ?? fetch;
  const now = opts.now ?? Date.now();
  const userDir = opts.userDir ?? userStrategiesDir();

  const feed = parseFeed(await (await get(fetchFn, opts.shelfUrl ?? shelfUrl(), "The Think Tank shelf")).json());
  if (!feed.ok) throw new StrategyError(`The Think Tank shelf is unreadable: ${feed.error}`);
  const s = feed.shelf.strategies.find((x) => x.id === ref);
  if (!s) throw new StrategyError(`${ref} is not on the Think Tank shelf (it may have been archived)`);
  const blocked = offerBlocker(s, now);
  if (blocked) throw new StrategyError(`${ref}: ${blocked}`);
  const url = s.links.agent_strategy;
  const want = s.links.agent_strategy_sha256?.toLowerCase();
  if (!url || !want) throw new StrategyError(`${ref}: the factory has not published an agent strategy for it`);
  if (!url.endsWith("/strategy.json")) throw new StrategyError(`${ref}: unexpected agent strategy URL ${url}`);

  const json = Buffer.from(await (await get(fetchFn, url, "strategy.json")).arrayBuffer());
  const md = Buffer.from(await (await get(fetchFn, url.replace(/strategy\.json$/, "STRATEGY.md"), "STRATEGY.md")).arrayBuffer());
  const sha256 = hashStrategy(json, md);
  if (sha256 !== want) throw new StrategyError(`${ref}: the files hash to ${sha256}, the shelf says ${want} — not installed`);

  const tpl = parseManagerTemplate(await (await get(fetchFn, s.links.manager_template as string, "manager.json")).json(), s);
  if (!tpl.ok) throw new StrategyError(`${ref}: ${tpl.reason}`);
  const t = tpl.template;

  const source: StrategySource = {
    schema: "envelop-mcp-lp.strategy-source/1",
    id: s.id,
    version: t.version,
    chainId: t.chainId,
    managerType: t.product,
    pools: t.pools.map((p) => p.poolId.toLowerCase()),
    operatorRequired: t.operator.required,
    sha256,
    ...(s.links.card ? { card: s.links.card } : {}),
    page: `https://unisafe.envelop.is/strategies/${strategySlug(s.id)}`,
    expiresAt: s.expires_at,
    fetchedAt: new Date(now).toISOString(),
  };

  // Stage next to the target, check it the way `run` will load it, then swap it in.
  const dir = join(userDir, ref);
  const tmp = `${dir}.tmp-${process.pid}`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  try {
    writeFileSync(join(tmp, "strategy.json"), json);
    writeFileSync(join(tmp, "STRATEGY.md"), md);
    writeFileSync(join(tmp, "source.json"), JSON.stringify(source, null, 2) + "\n");
    const loaded = loadStrategy(tmp, { packageVersion, managerType: t.product, chainId: t.chainId, sha256, bundledDir: null, userDir });
    if (loaded.id !== s.id) throw new StrategyError(`${ref}: strategy.json says it is ${loaded.id}`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dirname(dir), { recursive: true });
    renameSync(tmp, dir);
    return { ref, dir, source, title: s.title, actions: [...loaded.actions], strategy: s };
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

export type Binding = {
  chainId: number;
  address: string;
  strategy: string;
  sha256: string;
  scope?: { pools: string[]; salts?: string[] };
  mode?: "propose" | "live";
};

/**
 * Add or replace a manager's entry in autopilot.json, keeping everything else in the file as written.
 * A missing file becomes `{ mode: "propose", managers: [entry] }`. Returns whether an entry was replaced.
 */
export function bindManager(path: string, b: Binding): { replaced: boolean } {
  let raw: Record<string, unknown> = { mode: "propose", managers: [] };
  if (existsSync(path)) {
    try {
      raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    } catch (e) {
      throw new Error(`${path} is not JSON: ${(e as Error).message}`);
    }
  }
  const managers = Array.isArray(raw.managers) ? (raw.managers as Record<string, unknown>[]) : [];
  const same = (m: Record<string, unknown>) => m.chainId === b.chainId && String(m.address).toLowerCase() === b.address.toLowerCase();
  const prev = managers.find(same);
  const entry: Record<string, unknown> = {
    ...(prev ?? {}),
    chainId: b.chainId,
    address: b.address,
    strategy: b.strategy,
    sha256: b.sha256,
    ...(b.mode ? { mode: b.mode } : {}),
  };
  // Parameter overrides belong to the strategy they were written for.
  if (prev && prev.strategy !== b.strategy) delete entry.set;
  if (b.scope) entry.scope = b.scope;
  else delete entry.scope;
  raw.managers = prev ? managers.map((m) => (same(m) ? entry : m)) : [...managers, entry];
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(raw, null, 2) + "\n", { mode: 0o600 });
  return { replaced: !!prev };
}
