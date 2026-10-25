import { existsSync } from "node:fs";
import { zeroAddress, type Address, type Hex } from "viem";
import { expandHome, findManager, type McpConfig } from "./config.js";
import type { Runtime, ChainRuntime } from "./runtime.js";
import { redactUrls } from "./json.js";
import type { AutopilotSettings, ManagerRun } from "./engine.config.js";
import { managerKey, positionKey, type EngineState, type EngineStore, type JournalEvent } from "./engine.store.js";
import { decide, type Candidate, type Decision, type ManagerObs } from "./engine.decide.js";
import { observe, type InsightClient } from "./engine.observe.js";
import { opOf, proposeCandidate } from "./engine.act.js";
import { loadStrategy, type ResolvedStrategy } from "./strategy.js";

// One pass of the executor (task_203): for every manager in autopilot.json — observe, decide, let the
// brain settle what the rules hand it, and send at most one candidate per manager through the Writer
// (re-simulated, under the send lock, against the shared budget). Every decision lands in the journal;
// sends, failures and anything a human should look at go to the notifier.
//
// The brain only ever chooses among candidates the engine built, or holds. The contract is the outer
// fence (an operator cannot withdraw; its swaps are checked against the price oracle), the policy and
// the budget are the inner one, and neither is something a brain's answer can widen.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export type BrainInput = {
  manager: ManagerObs;
  strategy: ResolvedStrategy;
  candidates: Candidate[];
  /** Why the brain is asked: the judge signals that fired, an escalation. */
  asked: string[];
};
export type BrainAnswer = { choice: string; why: string };
export interface Brain {
  kind: "rules" | "session" | "api";
  /** A candidate id or "hold". Undefined = the brain could not answer (holds). */
  decide(input: BrainInput): Promise<BrainAnswer | undefined>;
}

/** The default: rules decide, and whatever they hand to a judge is held and reported. */
export const rulesBrain: Brain = { kind: "rules", decide: async () => undefined };
/** An open session decides through execute_candidate; the executor only records that it was asked. */
export const sessionBrain: Brain = { kind: "session", decide: async () => undefined };

export type PassDeps = {
  settings: AutopilotSettings;
  mcp: McpConfig;
  runtime: Runtime;
  store: EngineStore;
  insight: InsightClient;
  notify: (text: string) => Promise<void>;
  brain: Brain;
  packageVersion: string;
  now: number;
  log?: (...a: unknown[]) => void;
  /** Force the daily summary (`--summary`). */
  summary?: boolean;
};

export type PassResult = {
  managers: { label: string; positions: number; inRange: number; valueUsd?: number; sent?: string; held: number; blocked?: string; error?: string }[];
  sent: number;
};

const usd = (n?: number) => (n === undefined ? "$?" : `$${n < 1 ? n.toFixed(3) : n.toFixed(2)}`);
const opsToday = (ops: readonly number[], now: number) => ops.filter((t) => now - t < DAY).length;
const gasToday = (g: readonly { t: number; usd: number }[] | undefined, now: number) => (g ?? []).filter((x) => now - x.t < DAY).reduce((a, x) => a + x.usd, 0);

export async function runPass(d: PassDeps): Promise<PassResult> {
  const { settings, store, now } = d;
  const log = d.log ?? (() => {});
  const result: PassResult = { managers: [], sent: 0 };
  if (settings.stopFile && existsSync(expandHome(settings.stopFile))) {
    log(`stop file ${settings.stopFile} present — not running`);
    return result;
  }
  const notes: { key: string; text: string }[] = [];
  const events: Omit<JournalEvent, "seq" | "t" | "source">[] = [];

  for (const mr of settings.managers) {
    const row: PassResult["managers"][number] = { label: mr.label ?? `${mr.address.slice(0, 10)} (${mr.chainId})`, positions: 0, inRange: 0, held: 0 };
    result.managers.push(row);
    try {
      await runManager(d, mr, row, notes, events);
    } catch (e) {
      row.error = redactUrls((e as Error).message).slice(0, 300);
      events.push({ kind: "failed", chainId: mr.chainId, manager: mr.address, error: row.error });
      notes.push({ key: `err:${mr.chainId}:${mr.address}`, text: `⚠️ ${row.label}: ${row.error}` });
    }
    result.sent += row.sent ? 1 : 0;
  }

  // Throttled notes: a held candidate or a refusal repeats every pass while its condition holds.
  const fresh = await store.update((s) => {
    const out = notes.filter((n) => !(s.noted[n.key] && now - s.noted[n.key] < settings.notify.throttleHours * HOUR));
    for (const n of out) s.noted[n.key] = now;
    for (const [k, t] of Object.entries(s.noted)) if (now - t > 2 * DAY) delete s.noted[k];
    s.heartbeat = now;
    return out;
  });
  if (fresh.length) await d.notify(`LP autopilot (${settings.mode})\n${fresh.map((n) => n.text).join("\n")}`);

  events.push({ kind: "run", data: { managers: result.managers.length, sent: result.sent, mode: settings.mode } });
  await store.append(events);

  const today = new Date(now).toISOString().slice(0, 10);
  const due = d.summary || (new Date(now).getUTCHours() >= settings.notify.summaryHourUtc && store.read().lastSummaryDay !== today);
  if (due) {
    await d.notify(summary(store, result, now, settings.mode));
    await store.update((s) => void (s.lastSummaryDay = today));
  }
  return result;
}

async function runManager(
  d: PassDeps,
  mr: ManagerRun,
  row: PassResult["managers"][number],
  notes: { key: string; text: string }[],
  events: Omit<JournalEvent, "seq" | "t" | "source">[],
) {
  const { settings, store, now } = d;
  const mode = mr.mode ?? settings.mode;
  const chain = d.mcp.chains[mr.chainId];
  const entry = chain ? findManager(chain, mr.address) : undefined;
  if (!entry) throw new Error(`not whitelisted in the MCP config for chain ${mr.chainId} — add it there first`);
  const strategy = loadStrategy(mr.strategy, {
    packageVersion: d.packageVersion,
    managerType: entry.type,
    chainId: mr.chainId,
    sha256: mr.sha256,
    set: mr.set,
    budget: { opsPerDay: settings.limits.opsPerDay, gasUsdPerDay: settings.limits.gasUsdPerDay },
  });
  for (const c of strategy.clamped) notes.push({ key: `clamp:${mr.chainId}:${mr.address}:${c}`, text: `ℹ️ ${row.label}: override clamped — ${c}` });

  const rt = await d.runtime.get(mr.chainId);
  const state = store.read();
  const obs = await observe({ rt, entry, strategy, insight: d.insight, store, state, now, sample: true });
  row.positions = obs.positions.length;
  row.inRange = obs.positions.filter((p) => p.tick >= p.tickLower && p.tick < p.tickUpper).length;
  row.valueUsd = obs.positions.reduce<number | undefined>((a, p) => (a === undefined || p.valueUsd === undefined ? undefined : a + p.valueUsd), 0);

  const decision = decide(obs, strategy);
  const mKey = managerKey(mr.chainId, mr.address);
  await store.update((s) => {
    for (const [salt, upd] of Object.entries(decision.positions)) {
      const k = positionKey(mr.chainId, mr.address, salt);
      const rec = (s.positions[k] ??= { recenters: [] });
      if (upd.outSince === undefined) delete rec.outSince;
      else rec.outSince = upd.outSince;
    }
  });
  for (const f of decision.fired) {
    events.push({ kind: f.mode === "judge" ? "judge" : "decision", chainId: mr.chainId, manager: mr.address, salt: f.salt, action: f.signal, reason: f.detail, mode });
  }

  const blocked = await whyBlocked(d, rt, mr, mode, state);
  row.blocked = blocked;

  // Which candidate, if any. Rules take the ones no judge was asked about, best gain first; the brain
  // is asked when a judge signal fired or the strategy escalates this one.
  const plain = decision.candidates.filter((c) => !c.judge).sort((a, b) => (b.gainUsdPerDay ?? 0) - (a.gainUsdPerDay ?? 0));
  const firstOnChain = strategy.escalate.has("firstOpOnChain") && !Object.keys(state.managers).some((k) => k.startsWith(`${mr.chainId}:`) && state.managers[k].ops.length);
  const asked = [
    ...decision.fired.filter((f) => f.mode === "judge").map((f) => `${f.signal}${f.salt ? ` ${f.salt.slice(0, 10)}` : ""}: ${f.detail}`),
    ...(firstOnChain && d.brain.kind !== "rules" && decision.candidates.length ? ["first operation on this chain"] : []),
  ];
  let chosen: Candidate | undefined = firstOnChain && d.brain.kind !== "rules" ? undefined : plain[0];
  if (asked.length) {
    const answer = d.brain.kind === "rules" ? undefined : await d.brain.decide({ manager: obs, strategy, candidates: decision.candidates, asked }).catch(() => undefined);
    await store.update((s) => void ((s.managers[mKey] ??= { ops: [], failures: 0 }).judgedAt = now));
    if (answer) {
      events.push({ kind: "decision", chainId: mr.chainId, manager: mr.address, action: "brain", reason: `${answer.choice}: ${answer.why}`.slice(0, 500), mode });
      chosen = answer.choice === "hold" ? undefined : decision.candidates.find((c) => c.id === answer.choice);
    } else if (decision.candidates.some((c) => c.judge)) {
      const held = decision.candidates.filter((c) => c.judge);
      notes.push({
        key: `judge:${mKey}:${held.map((c) => c.id).join(",")}`,
        text: `🤔 ${row.label}: ${asked.join("; ")} — held ${held.length} candidate(s) for a decision${d.brain.kind === "session" ? " (session: execute_candidate)" : ""}`,
      });
    }
  }
  if (firstOnChain && d.brain.kind === "rules" && chosen) notes.push({ key: `first:${mr.chainId}`, text: `🔔 ${row.label}: first operation of the autopilot on chain ${mr.chainId}` });

  row.held = decision.holds.length;
  for (const h of decision.holds) events.push({ kind: "decision", chainId: mr.chainId, manager: mr.address, salt: h.salt, action: "hold", reason: `${h.signal}: ${h.reason}`, mode });
  if (!chosen) return;

  await act(d, rt, mr, mode, blocked, chosen, row, notes, events, obs);
}

async function whyBlocked(d: PassDeps, rt: ChainRuntime, mr: ManagerRun, mode: string, state: EngineState): Promise<string | undefined> {
  if (mode !== "live") return undefined;
  const authorized = rt.authStatus.find((a) => a.manager.toLowerCase() === mr.address.toLowerCase())?.authorized ?? false;
  if (!authorized) return "our operator is not set on this manager";
  if (!rt.chain.execute) return `execute is off for chain ${mr.chainId} in the MCP config`;
  const m = state.managers[managerKey(mr.chainId, mr.address)];
  if (m?.frozen) return `frozen since ${new Date(m.frozen.at).toISOString()}: ${m.frozen.reason}`;
  const ceiling = d.settings.limits.maxGasGwei[String(mr.chainId)];
  if (ceiling !== undefined) {
    const gwei = Number(await rt.clients.publicClient.getGasPrice()) / 1e9;
    if (gwei > ceiling) return `gas ${gwei.toFixed(2)} gwei over the ${ceiling} ceiling`;
  }
  return undefined;
}

async function act(
  d: PassDeps,
  rt: ChainRuntime,
  mr: ManagerRun,
  mode: string,
  blocked: string | undefined,
  c: Candidate,
  row: PassResult["managers"][number],
  notes: { key: string; text: string }[],
  events: Omit<JournalEvent, "seq" | "t" | "source">[],
  obs: ManagerObs & { prices: Record<string, number> },
) {
  const { store, now } = d;
  const mKey = managerKey(mr.chainId, mr.address);
  const salt = "salt" in c.spec ? c.spec.salt : undefined;
  const base = { chainId: mr.chainId, manager: mr.address, salt, action: c.spec.action, candidateId: c.id, mode: mode as "propose" | "live" };

  let intentId: Hex;
  try {
    intentId = (await proposeCandidate(rt, c.spec)).intentId;
  } catch (e) {
    const error = redactUrls((e as Error).message).slice(0, 400);
    events.push({ ...base, kind: "failed", reason: c.reason, error: `proposal refused: ${error}` });
    notes.push({ key: `refused:${c.id}`, text: `⚠️ ${row.label} ${c.spec.action} ${salt?.slice(0, 10) ?? ""} refused at proposal: ${error}` });
    return;
  }

  // Budget: checked and the op reserved under the send lock, so the executor and the MCP server
  // cannot both spend the last one. A send that then fails keeps its reservation — counting an op that
  // never landed is the safe way to be wrong.
  const budget = loadBudget(d, mr);
  const over = await store.update((s) => {
    const why =
      blocked ??
      (opsToday(s.managers[mKey]?.ops ?? [], now) >= budget.opsPerDay
        ? `${budget.opsPerDay} ops on this manager in 24 h`
        : budget.gasUsd !== undefined && c.costUsd !== undefined && gasToday(s.gas[String(mr.chainId)], now) + c.costUsd > budget.gasUsd
          ? `chain gas budget $${budget.gasUsd}/day would be exceeded`
          : undefined);
    if (!why && mode === "live") {
      const m = (s.managers[mKey] ??= { ops: [], failures: 0 });
      m.ops = [...m.ops.filter((t) => now - t < DAY), now];
    }
    return why;
  });

  if (mode !== "live" || over) {
    events.push({ ...base, kind: "decision", reason: `${c.reason} — simulated OK, not sent: ${over ?? "propose mode"}` });
    notes.push({ key: `sim:${c.id}`, text: `🧪 ${row.label} ${c.spec.action} ${salt?.slice(0, 10) ?? ""} simulated OK, not sent (${over ?? "propose mode"}) — ${c.reason}` });
    return;
  }

  try {
    const res = (await rt.writer.execute(intentId, opOf(c.spec.action))) as { txHash: Hex; status?: string; gasUsed?: bigint };
    const gasPrice = await rt.clients.publicClient.getGasPrice().catch(() => undefined);
    const ethUsd = obs.prices[zeroAddress];
    const spent = res.gasUsed !== undefined && gasPrice !== undefined && ethUsd !== undefined ? (Number(res.gasUsed) * Number(gasPrice) * ethUsd) / 1e18 : c.costUsd;
    const reverted = res.status === "reverted";
    await store.update((s) => {
      const m = (s.managers[mKey] ??= { ops: [], failures: 0 });
      if (spent !== undefined) (s.gas[String(mr.chainId)] ??= []).push({ t: now, usd: spent });
      if (reverted) return;
      m.failures = 0;
      if (salt) {
        const p = (s.positions[positionKey(mr.chainId, mr.address, salt)] ??= { recenters: [] });
        if (c.spec.action === "recenter") p.recenters = [...p.recenters.filter((t) => now - t < 7 * DAY), now];
        if (c.spec.action === "reinvest") p.reinvestAt = now;
        if (c.spec.action === "allocate_idle") p.allocatedAt = now;
      }
    });
    if (reverted) throw new Error(`transaction ${res.txHash} reverted`);
    row.sent = res.txHash;
    events.push({ ...base, kind: "decision", reason: c.reason, tx: res.txHash });
    await d.notify(`✅ ${row.label}: ${c.spec.action} ${salt?.slice(0, 10) ?? ""}\n${c.reason}\ntx ${res.txHash}${spent !== undefined ? ` · gas ${usd(spent)}` : ""}`);
  } catch (e) {
    const error = redactUrls((e as Error).message).slice(0, 400);
    let frozen = false;
    await store.update((s) => {
      const m = (s.managers[mKey] ??= { ops: [], failures: 0 });
      m.failures += 1;
      if (m.failures >= d.settings.limits.breakerFailures) {
        m.frozen = { at: now, reason: `${m.failures} failed sends in a row, last: ${error.slice(0, 120)}` };
        frozen = true;
      }
    });
    events.push({ ...base, kind: "failed", reason: c.reason, error });
    await d.notify(
      `❌ ${row.label}: ${c.spec.action} ${salt?.slice(0, 10) ?? ""} failed\n${error}${frozen ? `\n🧊 Manager frozen. \`envelop-mcp-lp autopilot unfreeze ${mr.chainId} ${mr.address}\` to resume.` : ""}`,
    );
  }
}

function loadBudget(d: PassDeps, mr: ManagerRun): { opsPerDay: number; gasUsd?: number } {
  const chain = d.mcp.chains[mr.chainId];
  const entry = chain ? findManager(chain, mr.address) : undefined;
  const s = loadStrategy(mr.strategy, {
    packageVersion: d.packageVersion,
    managerType: entry?.type ?? "volatile",
    set: mr.set,
    budget: { opsPerDay: d.settings.limits.opsPerDay, gasUsdPerDay: d.settings.limits.gasUsdPerDay },
  });
  return { opsPerDay: s.budget.opsPerDay, gasUsd: s.budget.gasUsdPerDay[String(mr.chainId)] };
}

function summary(store: EngineStore, r: PassResult, now: number, mode: string) {
  const day = store.journal(0, 100_000).events.filter((e) => now - e.t < DAY);
  const sent = day.filter((e) => e.kind === "sent");
  const failed = day.filter((e) => e.kind === "failed");
  const s = store.read();
  const gas = Object.entries(s.gas)
    .map(([c, g]) => `${c}: ${usd(gasToday(g, now))}`)
    .join(", ");
  return [
    `📊 LP autopilot (${mode}), last 24 h: ${sent.length} sent, ${failed.length} failed`,
    ...r.managers.map(
      (m) => `• ${m.label}: ${m.inRange}/${m.positions} in range, ${usd(m.valueUsd)}${m.blocked ? ` — ${m.blocked}` : ""}${m.error ? ` — ${m.error}` : ""}`,
    ),
    ...sent.slice(-10).map((e) => `✅ ${e.action} ${e.tx}`),
    ...(gas ? [`Gas: ${gas}`] : []),
  ].join("\n");
}

export type { Address, Decision };
