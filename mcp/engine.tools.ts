import { existsSync } from "node:fs";
import { z } from "zod";
import { getAddress, zeroAddress, type Address } from "viem";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { findManager, type McpConfig } from "./config.js";
import { PolicyError } from "./policy.js";
import { redactDeep, redactUrls } from "./json.js";
import type { Runtime } from "./runtime.js";
import { defaultAutopilotPath, loadAutopilotSettings, AutopilotSchema, type AutopilotSettings, type ManagerRun } from "./engine.config.js";
import { decide, type Candidate } from "./engine.decide.js";
import { InsightClient, observe, scopeFor } from "./engine.observe.js";
import { loadBudget, sendCandidate, whyBlocked } from "./engine.run.js";
import { managerKey } from "./engine.store.js";
import { loadStrategy } from "./strategy.js";

// The engine as MCP tools (task_204), for a session that is itself the brain (the `session` brain):
// it is woken by a journal event (Monitor on journal.jsonl), reads a brief, picks one candidate or
// holds, and executes it here. A candidate is addressed by its id — a hash of what it would do — not
// by an intent, which expires within a minute on an L2; execute_candidate rebuilds the engine's view,
// and only a candidate the engine still produces now can be sent, through the same budget, lock and
// breaker as the `run` executor.

const zChainId = z.number().int().positive();
const zAddress = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((s) => getAddress(s) as Address);

type Handle = <T>(fn: (a: T) => Promise<unknown>) => (a: T) => Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }>;

export function registerEngineTools(
  server: McpServer,
  deps: {
    config: McpConfig;
    runtime: Runtime;
    handle: Handle;
    version: string;
    requireWallet: () => Runtime;
    /** Injected by tests; otherwise from autopilot.json's insight origin and the wall clock. */
    insight?: InsightClient;
    now?: () => number;
    settingsPath?: string;
  },
) {
  const { config, runtime, handle, version } = deps;
  const store = runtime.engine;

  const settings = (): AutopilotSettings => {
    const path = deps.settingsPath ?? defaultAutopilotPath();
    return existsSync(path) ? loadAutopilotSettings(path) : AutopilotSchema.parse({});
  };
  /** The manager's line in autopilot.json, or the default strategy for its type. */
  const runFor = (s: AutopilotSettings, chainId: number, manager: Address): ManagerRun => {
    const found = s.managers.find((m) => m.chainId === chainId && m.address.toLowerCase() === manager.toLowerCase());
    if (found) return found;
    const chain = config.chains[chainId];
    const entry = chain ? findManager(chain, manager) : undefined;
    if (!entry) throw new PolicyError("manager_not_whitelisted", `Manager ${manager} is not whitelisted for chain ${chainId} in the config.`);
    return { chainId, address: manager, strategy: entry.type === "stable" ? "envelop/compound" : "envelop/follow-price", set: {} };
  };
  const requireStore = () => {
    if (!store) throw new PolicyError("engine_disabled", "The engine is disabled in the config (engine.enabled: false).");
    return store;
  };

  async function assess(chainId: number, manager: Address) {
    const st = requireStore();
    const s = settings();
    const mr = runFor(s, chainId, manager);
    const rt = await runtime.get(chainId);
    const entry = findManager(rt.chain, manager)!;
    const strategy = loadStrategy(mr.strategy, {
      packageVersion: version,
      managerType: entry.type,
      chainId,
      sha256: mr.sha256,
      set: mr.set,
      budget: { opsPerDay: s.limits.opsPerDay, gasUsdPerDay: s.limits.gasUsdPerDay },
    });
    const now = (deps.now ?? Date.now)();
    const scope = scopeFor(mr, strategy);
    const obs = await observe({ rt, entry, strategy, insight: deps.insight ?? new InsightClient(s.insight.origin), store: st, state: st.read(), now, scope });
    return { s, mr, rt, strategy, obs, scope, decision: decide(obs, strategy), now };
  }

  const candidateView = (c: Candidate) => ({
    candidateId: c.id,
    action: c.spec.action,
    ...("salt" in c.spec ? { salt: c.spec.salt } : {}),
    ...(c.spec.action === "recenter" || c.spec.action === "allocate_idle" ? { tickLower: c.spec.tickLower, tickUpper: c.spec.tickUpper } : {}),
    signal: c.signal,
    reason: c.reason,
    costUsd: c.costUsd,
    gainUsdPerDay: c.gainUsdPerDay,
    paybackDays: c.paybackDays,
    ...(c.judge ? { judge: c.judge } : {}),
  });

  server.registerTool(
    "get_brief",
    {
      title: "Autopilot brief for one manager",
      description:
        "What the autopilot engine sees for a manager: each position (in range or not, range, value and fees in USD, its own fee rate per day, hourly volatility), idle balances, the signals that fired and why each held, the candidates, the strategy in effect and what is left of today's budget. Read-only; the starting point for deciding anything.",
      inputSchema: { chainId: zChainId, manager: zAddress },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    handle(async ({ chainId, manager }: { chainId: number; manager: Address }) => {
      const a = await assess(chainId, manager);
      const st = requireStore().read();
      const m = st.managers[managerKey(chainId, manager)];
      const budget = loadBudget({ mcp: config, settings: a.s, packageVersion: version }, a.mr);
      // redactDeep: `fired`/`holds` carry text built from RPC errors (task_212).
      return redactDeep({
        chainId,
        manager,
        strategy: { id: a.strategy.id, version: a.strategy.version, sha256: a.strategy.sha256, objective: a.strategy.objective.text, guidance: a.strategy.guidance },
        // task_230: which positions the strategy runs; the rest of the manager is not in `positions`.
        scope: a.scope ? { pools: a.scope.pools, salts: a.scope.salts ?? "every position in these pools", from: a.scope.from, otherPositionsLeftAlone: a.obs.outOfScope } : "whole manager",
        positions: a.obs.positions.map((p) => ({
          salt: p.salt,
          poolId: p.poolId,
          inRange: p.tick >= p.tickLower && p.tick < p.tickUpper,
          tick: p.tick,
          tickLower: p.tickLower,
          tickUpper: p.tickUpper,
          valueUsd: p.valueUsd,
          feesUsd: p.feesUsd,
          feeUsdPerDay: p.feeUsdPerDay,
          hourlyVolatility: p.vol?.sigma,
          oracle: p.ref?.blocked ?? "ok",
        })),
        idle: a.obs.idle.map((i) => ({ currency: i.currency, symbol: i.symbol, amount: i.amount.toString(), usd: i.usd })),
        fired: a.decision.fired,
        holds: a.decision.holds,
        candidates: a.decision.candidates.map(candidateView),
        budget: {
          opsToday: (m?.ops ?? []).filter((t) => a.now - t < 86_400_000).length,
          opsPerDay: budget.opsPerDay,
          gasUsdToday: (st.gas[String(chainId)] ?? []).filter((g) => a.now - g.t < 86_400_000).reduce((x, g) => x + g.usd, 0),
          gasUsdPerDay: budget.gasUsd,
          frozen: m?.frozen,
        },
        journal: { path: requireStore().journalPath, lastSeq: st.journalSeq },
        ...(st.unconfirmed?.[managerKey(chainId, manager)] ? { unconfirmed: st.unconfirmed[managerKey(chainId, manager)] } : {}),
      });
    }),
  );

  server.registerTool(
    "list_candidates",
    {
      title: "Autopilot candidates for one manager",
      description:
        "The operations the engine would consider now for a manager, each with a stable candidateId, the signal behind it, its cost in USD, the fees per day it should add and the payback in days. `judge` marks one a rule handed to a brain (you) instead of deciding. Pass a candidateId to execute_candidate, or hold.",
      inputSchema: { chainId: zChainId, manager: zAddress },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    handle(async ({ chainId, manager }: { chainId: number; manager: Address }) => {
      const a = await assess(chainId, manager);
      return redactDeep({ chainId, manager, candidates: a.decision.candidates.map(candidateView), holds: a.decision.holds });
    }),
  );

  server.registerTool(
    "execute_candidate",
    {
      title: "Execute an autopilot candidate",
      description:
        "Rebuild the engine's view of the manager, and if it still produces this candidateId, propose → re-simulate → send it under the shared daily budget and the cross-process send lock (the same path the `run` executor takes). A candidate the engine no longer produces is refused (candidate_gone) — read list_candidates again. `why` is recorded in the journal. Obeys the autopilot mode: in propose mode it simulates and does not send.",
      inputSchema: { chainId: zChainId, manager: zAddress, candidateId: z.string().regex(/^c_[0-9a-f]{16}$/), why: z.string().max(500) },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    handle(async ({ chainId, manager, candidateId, why }: { chainId: number; manager: Address; candidateId: string; why: string }) => {
      deps.requireWallet();
      const st = requireStore();
      const a = await assess(chainId, manager);
      const c = a.decision.candidates.find((x) => x.id === candidateId);
      if (!c) {
        throw new PolicyError(
          "candidate_gone",
          `The engine does not produce ${candidateId} for this manager now (the price, the state or the budget changed). Read list_candidates again.`,
        );
      }
      const mode = a.mr.mode ?? a.s.mode;
      const blocked = await whyBlocked({ settings: a.s }, a.rt, a.mr, mode, st.read());
      const r = await sendCandidate({
        store: st,
        rt: a.rt,
        chainId,
        manager,
        mode,
        blocked,
        c,
        budget: loadBudget({ mcp: config, settings: a.s, packageVersion: version }, a.mr),
        ethUsd: a.obs.prices[zeroAddress],
        breakerFailures: a.s.limits.breakerFailures,
        now: a.now,
      });
      const salt = "salt" in c.spec ? c.spec.salt : undefined;
      await st.append([
        {
          kind: r.kind === "sent" || r.kind === "unconfirmed" || r.kind === "not_sent" ? "decision" : "failed",
          chainId,
          manager,
          salt,
          action: c.spec.action,
          candidateId,
          mode,
          reason: `session: ${why}${r.kind === "not_sent" ? ` — not sent: ${r.why}` : r.kind === "unconfirmed" ? " — sent, not confirmed within the wait (the next executor pass settles it)" : ""}`,
          ...(r.kind === "sent" || r.kind === "unconfirmed" ? { tx: r.tx } : {}),
          ...(r.kind === "refused" || r.kind === "failed" ? { error: r.error } : {}),
        },
      ]);
      await st.update((s) => void ((s.managers[managerKey(chainId, manager)] ??= { ops: [], failures: 0 }).judgedAt = a.now));
      if (r.kind === "refused") throw new PolicyError("candidate_refused", `Proposal refused: ${r.error}`);
      if (r.kind === "failed") throw new PolicyError("candidate_failed", `Send failed: ${r.error}${r.frozen ? " — the manager is now frozen (autopilot unfreeze)." : ""}`);
      return { chainId, manager, candidateId, ...r };
    }),
  );

  server.registerTool(
    "get_journal",
    {
      title: "Autopilot journal",
      description:
        "Engine events after a cursor (`after` = the last seq you saw; 0 for the oldest kept): decisions, holds, `judge` events waiting for a brain, sends with their tx, failures, executor passes. `next` is the cursor for the next call; `gap` means events between your cursor and the first returned were rotated away.",
      inputSchema: { after: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(500).default(100) },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    handle(async ({ after, limit }: { after: number; limit: number }) => redactDeep({ path: requireStore().journalPath, ...requireStore().journal(after, limit) })),
  );

  server.registerTool(
    "get_budget",
    {
      title: "Autopilot budget left today",
      description: "Per manager in the autopilot config: ops in the last 24 h against the strategy's limit, gas USD spent on its chain against the limit, failures in a row and whether it is frozen; and when the executor last ran.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    handle(async () => {
      const st = requireStore().read();
      const s = settings();
      const now = (deps.now ?? Date.now)();
      return {
        lastPass: st.heartbeat ? new Date(st.heartbeat).toISOString() : null,
        mode: s.mode,
        brain: s.brain.kind,
        managers: s.managers.map((mr) => {
          const m = st.managers[managerKey(mr.chainId, mr.address)];
          let budget: { opsPerDay: number; gasUsd?: number } | { error: string };
          try {
            budget = loadBudget({ mcp: config, settings: s, packageVersion: version }, mr);
          } catch (e) {
            budget = { error: redactUrls((e as Error).message) };
          }
          return {
            chainId: mr.chainId,
            manager: mr.address,
            strategy: mr.strategy,
            opsToday: (m?.ops ?? []).filter((t) => now - t < 86_400_000).length,
            gasUsdToday: (st.gas[String(mr.chainId)] ?? []).filter((g) => now - g.t < 86_400_000).reduce((x, g) => x + g.usd, 0),
            budget,
            failures: m?.failures ?? 0,
            frozen: m?.frozen,
          };
        }),
      };
    }),
  );
}
