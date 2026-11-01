import { createServer } from "node:http";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CHAIN_BY_ID } from "@config/chains";
import { makeClients } from "./config.js";
import { evaluateManager, managerLinks, mergeConditions, observedBy, short, type CheckConfig, type Condition, type Kind } from "./monitor/checks.js";
import { migrateOpen, pick, POSITION_KINDS, render, step, type Entry, type Open, type Step } from "./monitor/alerts.js";
import { discover, readChain, type Discovery, type MonitorClient } from "./monitor/collect.js";
import { telegramSender, type Sender } from "./monitor/telegram.js";
import { counted, firstDelayMs, formatCounter, gate, newCounter, nextDelayMs, pacedFetch, type RpcCounter } from "./monitor/pace.js";

/**
 * lp-monitor — watches every production position and says so in Telegram when one needs a hand.
 *
 * A separate process from lp-insight, built from the same image (task_170). Not a loop inside the
 * insight server: that one answers questions and holds no side effects, and a deploy restarting it
 * should not also reset alert timers. Not on the CI box beside the site synthetic: the thing watched
 * here is the chain, which does not die with this host, and the RPC credentials live here. What does
 * die with this host is the monitor itself — which is why it publishes `/healthz/monitor` and the
 * synthetic on the CI box alarms when that goes stale.
 *
 * Every cycle: discover managers (incrementally), read them, evaluate, step the alert state, send one
 * summary, persist. The state file is the only memory; losing it costs one repeated alert and one
 * dwell window, nothing more.
 */

const env = process.env;
const num = (k: string, d: number) => (env[k] !== undefined && env[k] !== "" && Number.isFinite(Number(env[k])) ? Number(env[k]) : d);

const INTERVAL = num("MONITOR_INTERVAL_SEC", 300);
const RENOTIFY = num("MONITOR_RENOTIFY_SEC", 6 * 3600);
const RPC_DWELL = num("MONITOR_RPC_DWELL_SEC", 900);
const READ_DWELL = num("MONITOR_READ_DWELL_SEC", 1800);
const CLEAR = num("MONITOR_CLEAR_SEC", 900);
// Market kinds swing with the price, on an hour's period (task_174); rpc/sequencer/read/oracle keep a
// quick ✅, which is useful there.
const MARKET_CLEAR = num("MONITOR_MARKET_CLEAR_SEC", 3600);
const clearOf = (k: Kind) => (k === "spot" || k === "range" ? MARKET_CLEAR : CLEAR);
const STATE_FILE = env.MONITOR_STATE_FILE ?? "/data/monitor-state.json";
const PORT = num("MONITOR_PORT", 8788);
const CHAINS = (env.MONITOR_CHAINS ?? "1,130,8453,42161").split(",").map((s) => Number(s.trim())).filter(Boolean);
// Pacing and phase (task_176): the monitor shares its provider key with the site, lp-insight and
// fast_api, and a one-second burst of its reads once turned the site's own RPC probe red for 35 minutes.
const RPC_CONCURRENCY = num("MONITOR_RPC_CONCURRENCY", 4);
const RPC_RPS = num("MONITOR_RPC_RPS", 10);
const RPC_RETRY_DELAY_MS = num("MONITOR_RPC_RETRY_DELAY_MS", 500);
const START_JITTER = num("MONITOR_START_JITTER_SEC", 60);
const INTERVAL_JITTER = num("MONITOR_INTERVAL_JITTER", 0.1);
const CHECKS: CheckConfig = {
  rangeDwellSec: num("MONITOR_RANGE_DWELL_SEC", 1800),
  oracleDwellSec: num("MONITOR_ORACLE_DWELL_SEC", 900),
  idleDwellSec: num("MONITOR_IDLE_DWELL_SEC", 6 * 3600),
  idleMinUsd: num("MONITOR_IDLE_MIN_USD", 10),
  minPositionUsd: num("MONITOR_MIN_POSITION_USD", 1),
  spotClearRatio: num("MONITOR_SPOT_CLEAR_RATIO", 0.8),
  rangeClearFraction: num("MONITOR_RANGE_CLEAR_FRACTION", 0.1),
};

type State = { version: 1; open: Open; discovery: Record<string, Discovery> };
type ChainHealth = { ok: boolean; managers: number; positions: number; error?: string; at: number };

function loadState(): State {
  try {
    const s = JSON.parse(readFileSync(STATE_FILE, "utf8")) as State;
    if (s.version === 1) return { ...s, open: migrateOpen(s.open ?? {}) };
  } catch {
    // First run, or a file from a format that no longer exists: start clean (see header).
  }
  return { version: 1, open: {}, discovery: {} };
}

function saveState(s: State) {
  // tmp + rename: a crash mid-write leaves the previous file, never half of one.
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  const tmp = `${STATE_FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(s));
  renameSync(tmp, STATE_FILE);
}

const sendLog = join(dirname(STATE_FILE), "monitor.sendlog");
// TG_CHAT is the duty chat (Envelop-WatchDog): only "the monitor is blind" and a sequencer down.
// Position states go to MONITOR_POSITIONS_TG_CHAT; unset — log only (see POSITION_KINDS).
const streams: { title: string; send: Sender; keep: (e: Pick<Entry, "kind">) => boolean }[] = [
  {
    title: "unisafe · монитор",
    send: telegramSender({ token: env.TG_TOKEN, chat: env.TG_CHAT, sendLog, html: true }),
    keep: (e) => !POSITION_KINDS.has(e.kind),
  },
  {
    title: "unisafe · позиции (к сведению)",
    send: telegramSender({ token: env.TG_TOKEN, chat: env.MONITOR_POSITIONS_TG_CHAT, sendLog, html: true }),
    keep: (e) => POSITION_KINDS.has(e.kind),
  },
];
// One counter per chain, reset every cycle; the transport's fetch and the client wrapper both write it.
const counters = new Map<number, RpcCounter>();
const counterOf = (chainId: number) => {
  let c = counters.get(chainId);
  if (!c) counters.set(chainId, (c = newCounter()));
  return c;
};
const clients = new Map<number, MonitorClient>();
for (const [chainId, client] of makeClients(env, {
  // MONITOR_RPC_URL_<chainId>, when set, is the monitor's own key; otherwise the shared variable.
  overridePrefix: "MONITOR_RPC_URL_",
  retryDelayMs: RPC_RETRY_DELAY_MS,
  // Per chain, not per process: the limit being respected is the provider's, and that is per key.
  fetchFor: (chainId) => pacedFetch(gate({ concurrency: RPC_CONCURRENCY, rps: RPC_RPS }), counterOf(chainId)),
})) {
  clients.set(chainId, counted(client as unknown as MonitorClient, counterOf(chainId)));
}
const health: { startedAt: number; lastCycleAt?: number; lastCycleMs?: number; open: number; chains: Record<string, ChainHealth> } = {
  startedAt: Math.floor(Date.now() / 1000),
  open: 0,
  chains: {},
};

async function cycle(state: State): Promise<State> {
  const t0 = Date.now();
  const now = Math.floor(t0 / 1000);
  const conditions: Condition[] = [];
  // Which keys this cycle had eyes on — see `observedBy` in checks.ts.
  const observedChains = new Set<number>();
  const observedManagers = new Set<string>();
  const discovery = { ...state.discovery };
  for (const c of counters.values()) Object.assign(c, newCounter());

  await Promise.all(
    CHAINS.map(async (chainId) => {
      const name = CHAIN_BY_ID[chainId]?.name ?? `chain ${chainId}`;
      const client = clients.get(chainId);
      if (!client) {
        health.chains[chainId] = { ok: false, managers: 0, positions: 0, error: "no RPC configured", at: now };
        return;
      }
      try {
        const d = await discover(client, chainId, discovery[chainId]);
        discovery[chainId] = d;
        const r = await readChain(client, chainId, name, d.managers);
        observedChains.add(chainId);
        for (const s of r.snaps) {
          observedManagers.add(`${chainId}:${s.manager.toLowerCase()}`);
          conditions.push(...evaluateManager(s, r.tokens, CHECKS));
        }
        for (const f of r.failed) {
          conditions.push({
            key: `${chainId}:${f.manager.toLowerCase()}:read`,
            kind: "read",
            dwellSec: READ_DWELL,
            text: `${name} · ${short(f.manager)} — не читается через UniLens: ${f.error}`,
            links: managerLinks(chainId, f.manager),
          });
        }
        for (const s of r.sequencerDown) {
          conditions.push({
            key: `${chainId}:sequencer`,
            kind: "sequencer",
            dwellSec: 0,
            text: `${name} — sequencer uptime feed ${short(s)} сообщает: секвенсер лежит; оракул отказывает всем операторам`,
          });
        }
        const positions = r.snaps.reduce((n, s) => n + s.positions.filter((p) => p.liquidity > 0n).length, 0);
        health.chains[chainId] = { ok: true, managers: d.managers.length, positions, at: now };
      } catch (e) {
        const error = (e as { shortMessage?: string }).shortMessage ?? String(e).slice(0, 200);
        conditions.push({ key: `${chainId}:rpc`, kind: "rpc", dwellSec: RPC_DWELL, text: `${name} — монитор слеп: RPC не отвечает (${error})` });
        health.chains[chainId] = { ...(health.chains[chainId] ?? { managers: 0, positions: 0 }), ok: false, error, at: now };
      }
    }),
  );

  const merged = mergeConditions(conditions);
  const s = step(state.open, merged, observedBy(observedChains, observedManagers, state.open), now, RENOTIFY, clearOf);
  const next = await deliver(s, state.open, now);
  health.lastCycleAt = now;
  health.lastCycleMs = Date.now() - t0;
  health.open = Object.values(next).filter((e) => e.notifiedAt !== undefined).length;
  console.log(
    `[monitor] cycle ${health.lastCycleMs} ms · ` +
      CHAINS.map((c) => `${c}:${health.chains[c]?.ok ? `${health.chains[c].managers}m/${health.chains[c].positions}p` : "FAIL"}`).join(" ") +
      ` · rpc ${CHAINS.filter((c) => counters.has(c)).map((c) => formatCounter(c, counters.get(c)!)).join("; ")}` +
      ` · conditions ${merged.filter((c) => !c.sustain).length} (+${merged.filter((c) => c.sustain).length} near the edge), alerting ${health.open}, fired ${s.fired.length}, resolved ${s.resolved.length}`,
  );
  return { version: 1, open: next, discovery };
}

/**
 * Send the cycle's summary; on failure, roll the state back for exactly what the summary carried, so
 * the next cycle tries again instead of a lost 🔴 being recorded as sent.
 */
async function deliver(s: Step, prev: Open, now: number): Promise<Open> {
  const next = { ...s.next };
  for (const st of streams) {
    const part = pick(s, st.keep);
    let ok = true;
    for (const p of render(part, now, st.title)) ok = (await st.send(p)) && ok;
    if (ok) continue;
    for (const f of part.fired) if (next[f.key]) next[f.key] = { ...next[f.key], notifiedAt: undefined, lastNotified: undefined };
    for (const r of part.reminders) if (next[r.key]) next[r.key] = { ...next[r.key], lastNotified: prev[r.key]?.lastNotified };
    for (const r of part.resolved) next[r.key] = prev[r.key];
  }
  return next;
}

// ─────────────────────────── liveness ───────────────────────────

/**
 * `/healthz/monitor` is what tells anyone outside that the monitor is alive. 200 while the last
 * complete cycle is fresher than three intervals, 503 otherwise — the site synthetic on the CI box
 * checks it, because silence from a dead monitor is indistinguishable from "all positions fine".
 */
function healthy() {
  const now = Math.floor(Date.now() / 1000);
  const ref = health.lastCycleAt ?? health.startedAt;
  // The first cycle includes a full factory scan (minutes on Arbitrum); give it room before calling it dead.
  const budget = health.lastCycleAt ? 3 * INTERVAL : 3 * INTERVAL + 600;
  return { ok: now - ref <= budget, ageSec: now - ref };
}

createServer((req, res) => {
  if (req.url === "/healthz/monitor" || req.url === "/healthz") {
    const h = healthy();
    res.writeHead(h.ok ? 200 : 503, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({ status: h.ok ? "ok" : "stale", ageSec: h.ageSec, intervalSec: INTERVAL, ...health }));
    return;
  }
  res.writeHead(404).end();
}).listen(PORT, () =>
  console.log(
    `[monitor] liveness on :${PORT}/healthz/monitor, chains ${CHAINS.join(",")}, every ${INTERVAL}s ±${Math.round(INTERVAL_JITTER * 100)}%, ` +
      `rpc ≤${RPC_CONCURRENCY} in flight, ≤${RPC_RPS}/s per chain`,
  ),
);

// ─────────────────────────── loop ───────────────────────────

let stopping = false;
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    stopping = true;
    process.exit(0);
  });
}

let state = loadState();
// A random start, so a deploy that restarts every consumer of the key in one second does not also
// align this loop with the site's health probe for the life of the process (task_176).
const first = firstDelayMs(START_JITTER);
console.log(`[monitor] first cycle in ${Math.round(first / 1000)}s`);
await new Promise((r) => setTimeout(r, first));
while (!stopping) {
  const started = Date.now();
  try {
    state = await cycle(state);
    saveState(state);
  } catch (e) {
    // A cycle that throws as a whole is a bug, not a chain problem (those are caught per chain). Keep
    // going; the liveness endpoint goes stale if it keeps happening, and that is the alarm.
    console.error("[monitor] cycle failed:", e);
  }
  await new Promise((r) => setTimeout(r, nextDelayMs(INTERVAL, Date.now() - started, INTERVAL_JITTER)));
}
