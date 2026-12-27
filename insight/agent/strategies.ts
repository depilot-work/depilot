import { getShelf, type ShelfStrategy } from "@/lib/data/thinkTank";
import { getStrategyTemplate } from "@/lib/data/thinkTankManager";
import { offerBlocker, strategySlug } from "@/lib/strategyTemplate";
import { get, hashStrategy, WatchStrategyError } from "../watch/strategies.js";
import { AgentInputError } from "./errors.js";

/**
 * Think Tank strategies for an agent (task_249, stage 1): the shelf the app's landing and /strategies show
 * (src/lib/data/thinkTank — the same parser, the same freshness rules), and one strategy in full with its
 * agent rules (`strategy.json` + `STRATEGY.md`) refused unless the pair hashes to the shelf's sha256 — the
 * check the local server's `strategy add` and the Watcher make (watch/strategies.ts `hashStrategy`).
 *
 * Reads only. What to do with a strategy is the agent's: create a manager for it (`prepare_create_manager`
 * with `strategy`), install it in the local `depilot-operator` server, or have the Watcher follow it.
 */

export type StrategyDeps = { fetchImpl?: typeof fetch; now?: number; publicBase: string };

/** What `list_strategies` says of one shelf entry. */
export function strategySummary(s: ShelfStrategy, deps: Pick<StrategyDeps, "now" | "publicBase">) {
  const blocked = offerBlocker(s, deps.now ?? Date.now());
  const slug = strategySlug(s.id);
  return {
    id: s.id,
    slug,
    title: s.title,
    summary: s.summary,
    chainId: s.chain_id,
    product: s.manager_type,
    pair: s.pair,
    fee: s.fee,
    riskClass: s.risk_class,
    version: s.version,
    stage: s.stage,
    pools: s.pools.map((p) => ({ poolId: p.pool_id, label: p.label, allocationShare: p.allocation_share, tokens: p.tokens })),
    paper: s.paper,
    backtest: s.backtest,
    profile: s.profile,
    releasedAt: s.released_at,
    expiresAt: s.expires_at,
    /** null ⇒ it may be started now; otherwise why the shelf itself says not to. */
    blocked,
    links: {
      app: `${deps.publicBase}/strategies/${slug}`,
      card: s.links.card,
      managerTemplate: s.links.manager_template,
      agentStrategy: s.links.agent_strategy,
      agentStrategySha256: s.links.agent_strategy_sha256,
    },
  };
}

export async function listStrategies(deps: StrategyDeps) {
  const shelf = await getShelf({ fetchImpl: deps.fetchImpl, now: deps.now });
  return {
    fresh: shelf.fresh,
    generatedAt: shelf.generatedAt === null ? null : new Date(shelf.generatedAt).toISOString(),
    ageHours: shelf.ageHours,
    catalogUrl: shelf.catalogUrl,
    ...(shelf.error ? { error: shelf.error } : {}),
    ...(shelf.fresh === "hidden" && shelf.strategies.length
      ? { note: "The shelf is over 24 h old; the app hides it. Treat the paper numbers as that old." }
      : {}),
    strategies: shelf.strategies.map((s) => strategySummary(s, deps)),
  };
}

/** `think-tank/<slug>` or the bare slug. */
export function normaliseStrategyId(id: string): string {
  const t = id.trim();
  return t.startsWith("think-tank/") ? t : `think-tank/${t}`;
}

/** The shelf entry for `id` (or its slug), or an AgentInputError naming why there is none. */
export async function findStrategy(id: string, deps: StrategyDeps): Promise<ShelfStrategy> {
  const shelf = await getShelf({ fetchImpl: deps.fetchImpl, now: deps.now });
  if (!shelf.strategies.length) throw new AgentInputError(`The Think Tank shelf is unavailable${shelf.error ? `: ${shelf.error}` : ""}`, 503);
  const want = normaliseStrategyId(id);
  const s = shelf.strategies.find((x) => x.id === want || strategySlug(x.id) === strategySlug(want));
  if (!s) throw new AgentInputError(`${want} is not on the Think Tank shelf (list_strategies names what is)`, 404);
  return s;
}

type Rules =
  | { ok: true; sha256: string; strategy: unknown; strategyMd: string; urls: { json: string; md: string } }
  | { ok: false; reason: string };

/** strategy.json + STRATEGY.md, only when they hash to the shelf's sha256. */
export async function loadRules(s: ShelfStrategy, fetchImpl: typeof fetch = fetch): Promise<Rules> {
  const url = s.links.agent_strategy;
  const want = s.links.agent_strategy_sha256?.toLowerCase();
  if (!url || !want || !url.endsWith("/strategy.json")) return { ok: false, reason: "The factory has not published this strategy's agent rules." };
  const md = url.replace(/strategy\.json$/, "STRATEGY.md");
  try {
    const jsonBytes = new Uint8Array(await (await get(fetchImpl, url, "strategy.json")).arrayBuffer());
    const mdBytes = new Uint8Array(await (await get(fetchImpl, md, "STRATEGY.md")).arrayBuffer());
    const sha256 = hashStrategy(jsonBytes, mdBytes);
    if (sha256 !== want) {
      return { ok: false, reason: `The rules hash to ${sha256}, the shelf says ${want}: refused — do not use a copy of them either.` };
    }
    let strategy: unknown;
    try {
      strategy = JSON.parse(Buffer.from(jsonBytes).toString("utf8"));
    } catch {
      return { ok: false, reason: "strategy.json is not JSON." };
    }
    return { ok: true, sha256, strategy, strategyMd: Buffer.from(mdBytes).toString("utf8"), urls: { json: url, md } };
  } catch (e) {
    if (e instanceof WatchStrategyError) return { ok: false, reason: e.message };
    throw e;
  }
}

export async function getStrategy(id: string, deps: StrategyDeps) {
  const s = await findStrategy(id, deps);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const [rules, tpl] = await Promise.all([loadRules(s, fetchImpl), getStrategyTemplate(s, { fetchImpl, now: deps.now })]);
  const actions = rules.ok && Array.isArray((rules.strategy as { actions?: unknown })?.actions) ? ((rules.strategy as { actions: unknown[] }).actions as unknown[]) : null;
  return {
    ...strategySummary(s, deps),
    playbook: s.playbook,
    /** The strategy's actions from its verified rules (`recenter`, `notify`, …); null without them. */
    actions,
    rules,
    template: tpl.ok
      ? {
          ok: true as const,
          chainId: tpl.template.chainId,
          product: tpl.template.product,
          pools: tpl.template.pools.map((p) => ({ poolId: p.poolId, key: p.key, label: p.label, allocationShare: p.allocationShare, widthTicks: p.widthTicks })),
          operator: tpl.template.operator,
          entry: tpl.template.entry,
        }
      : { ok: false as const, reason: tpl.reason },
    next: [
      tpl.ok
        ? `To run it: prepare_create_manager with strategy "${s.id}" (the owner sends that transaction), deposit, then add an operator with prepare_set_operator.`
        : "This strategy cannot be created from its template here; the reason is in `template`.",
      `watch_strategy("${s.id}") says whether the Watcher can follow it, and how.`,
      rules.ok
        ? `An operator runs it with the local server: \`npx @depilot/operator strategy add ${s.id} --manager 0x…\` installs these same files, checked against the same sha256.`
        : "No verified rules: an operator agent cannot run it.",
    ],
  };
}
