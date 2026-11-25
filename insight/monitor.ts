import { createServer } from "node:http";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { verifyTypedData } from "viem";
import { CHAIN_BY_ID } from "@config/chains";
import { makeClients } from "./config.js";
import { evaluateManager, managerLinks, mergeConditions, observedBy, short, type CheckConfig, type Condition, type Kind } from "./monitor/checks.js";
import { migrateOpen, pick, POSITION_KINDS, render, step, type Entry, type Open, type Step } from "./monitor/alerts.js";
import { discover, readChain, type ChainRead, type Discovery, type MonitorClient } from "./monitor/collect.js";
import { telegramSender, type Sender } from "./monitor/telegram.js";
import { Watcher, type WatchClient } from "./watch/service.js";
import { handleWatch } from "./watch/api.js";
import { pollUpdates } from "./watch/bot.js";
import { AUTHORIZATION_STATE_ABI, BALANCE_OF_ABI, x402Gate } from "./watch/payment.js";
import { readRelayer, relayerConditions, relayerObserved, isRelayerKey } from "./monitor/relayer.js";
import { deliverExecutorNotes, executorLink } from "./watch/executorLink.js";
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
// The relayer (task_249, stage 2): read every cycle, alerted on like rpc/sequencer. "off" turns it off.
const RELAYER_URL = env.RELAYER_URL === "off" ? undefined : (env.RELAYER_URL?.trim() || "http://lp_relayer_prod:8790");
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
const watchClients = new Map<number, WatchClient>();
for (const [chainId, client] of makeClients(env, {
  // MONITOR_RPC_URL_<chainId>, when set, is the monitor's own key; otherwise the shared variable.
  overridePrefix: "MONITOR_RPC_URL_",
  retryDelayMs: RPC_RETRY_DELAY_MS,
  // Per chain, not per process: the limit being respected is the provider's, and that is per key.
  fetchFor: (chainId) => pacedFetch(gate({ concurrency: RPC_CONCURRENCY, rps: RPC_RPS }), counterOf(chainId)),
})) {
  const c = counted(client as unknown as MonitorClient, counterOf(chainId));
  clients.set(chainId, c);
  const raw = client as unknown as WatchClient;
  watchClients.set(chainId, { ...c, verifyTypedData: (a: unknown) => raw.verifyTypedData(a) });
}

// ─────────────────────────── Сторож (task_232) ───────────────────────────
// Owner-facing watches of Think Tank strategies. Its own bot (WATCH_TG_TOKEN / WATCH_TG_BOT — not the
// WatchDog bot), its own state file next to the monitor's. Without the bot it still serves the API and
// the app shows the advice; messages are logged instead of sent.
const watchSendLog = join(dirname(STATE_FILE), "watch.sendlog");
const watchBot = env.WATCH_TG_TOKEN && env.WATCH_TG_BOT ? { token: env.WATCH_TG_TOKEN, username: env.WATCH_TG_BOT.replace(/^@/, "") } : undefined;
// Payment (x402, CDP facilitator): on only with a price, a payee and facilitator credentials (or a
// facilitator URL of our own). Without them the Watcher runs as a free beta of WATCH_PERIOD_DAYS.
const WATCH_PRICE = num("WATCH_PRICE_USDC", 0);
const facilitatorUrl = env.WATCH_X402_FACILITATOR ?? "https://api.cdp.coinbase.com/platform/v2/x402";
const cdp = env.CDP_API_KEY_ID && env.CDP_API_KEY_SECRET ? { keyId: env.CDP_API_KEY_ID, keySecret: env.CDP_API_KEY_SECRET } : undefined;
const watchPayment =
  WATCH_PRICE > 0 && env.WATCH_PAY_TO && /^0x[0-9a-fA-F]{40}$/.test(env.WATCH_PAY_TO) && (cdp || env.WATCH_X402_FACILITATOR)
    ? x402Gate({
        priceUsdc: WATCH_PRICE,
        payTo: env.WATCH_PAY_TO as `0x${string}`,
        networks: (env.WATCH_X402_NETWORKS ?? "eip155:8453,eip155:42161").split(",").map((x) => x.trim()).filter(Boolean),
        facilitatorUrl,
        cdp,
        authorizationUsed: async (network, asset, from, nonce) => {
          const c = watchClients.get(Number(network.split(":")[1]));
          if (!c) return false;
          return (await c.readContract({ address: asset, abi: AUTHORIZATION_STATE_ABI, functionName: "authorizationState", args: [from, nonce] })) === true;
        },
        // A contract-wallet payer (ERC-1271/6492) is checked by the chain; with no client, the EOA check (task_247).
        // Offline first (an EOA: no RPC, so a flaky node cannot refuse an honest payment), then the chain.
        verifyTypedData: async (network, args) => {
          if (await verifyTypedData(args).catch(() => false)) return true;
          const c = watchClients.get(Number(network.split(":")[1]));
          return c ? c.verifyTypedData(args as never) : false;
        },
        balanceOf: async (network, asset, owner) => {
          const c = watchClients.get(Number(network.split(":")[1]));
          if (!c) throw new Error(`no client for ${network}`);
          return (await c.readContract({ address: asset, abi: BALANCE_OF_ABI, functionName: "balanceOf", args: [owner] })) as bigint;
        },
      })
    : undefined;
console.log(`[watch] ${watchPayment ? `x402 on, ${WATCH_PRICE} USDC per ${num("WATCH_PERIOD_DAYS", 30)} days` : "free beta (no payment configured)"}, bot ${env.WATCH_TG_BOT ?? "off"}`);
// The cloud executor's notes go out through this bot (task_273): links and the queue live in the relayer.
const execLink = RELAYER_URL ? executorLink(RELAYER_URL) : undefined;
const watcher = new Watcher({
  executor: execLink,
  file: env.WATCH_STATE_FILE ?? join(dirname(STATE_FILE), "watch-state.json"),
  clientFor: (chainId) => watchClients.get(chainId),
  send: (chat, html) => telegramSender({ token: watchBot?.token, chat: String(chat), sendLog: watchSendLog, html: true })(html),
  periodDays: num("WATCH_PERIOD_DAYS", 30),
  agentGraceSec: num("WATCH_AGENT_GRACE_SEC", 7200),
  renotifySec: num("WATCH_RENOTIFY_SEC", 12 * 3600),
  bot: watchBot,
  payment: watchPayment,
  priceUsdc: WATCH_PRICE,
});
void watcher.warmTitles().catch(() => undefined);
const health: {
  startedAt: number;
  lastCycleAt?: number;
  lastCycleMs?: number;
  open: number;
  chains: Record<string, ChainHealth>;
  relayer?: { ok: boolean; at: number; error?: string; chains?: Record<string, string> };
} = {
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
  const reads = new Map<number, ChainRead>();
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
        reads.set(chainId, r);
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

  try {
    await watcher.cycle(reads, now);
    // The cloud executor's queued notes (task_273), delivered through the Watcher bot.
    if (execLink && watchBot) {
      const sent = await deliverExecutorNotes(execLink, (chat, html) => telegramSender({ token: watchBot.token, chat: String(chat), sendLog: watchSendLog, html: true })(html)).catch(() => 0);
      if (sent) console.log(`[monitor] executor notes delivered: ${sent}`);
    }
  } catch (e) {
    console.error("[watch] cycle failed:", e);
  }

  let relayerAnswered = false;
  if (RELAYER_URL) {
    const r = await readRelayer(RELAYER_URL);
    relayerAnswered = !("error" in r);
    health.relayer = "error" in r ? { ok: false, error: r.error, at: now } : { ok: true, at: now, chains: Object.fromEntries(r.chains.map((c) => [c.chainId, `${c.status}/${c.capacity}`])) };
    conditions.push(...relayerConditions(r, { downDwellSec: RPC_DWELL }));
  }

  const merged = mergeConditions(conditions);
  const chainsObserved = observedBy(observedChains, observedManagers, state.open);
  const relayerSeen = relayerObserved(relayerAnswered);
  const observed = (key: string) => (isRelayerKey(key) ? !!RELAYER_URL && relayerSeen(key) : chainsObserved(key));
  const s = step(state.open, merged, observed, now, RENOTIFY, clearOf);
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

createServer(async (req, res) => {
  if (await handleWatch(req, res, watcher)) return;
  // The relayer has no public route; its liveness is republished here for the site synthetic (task_249).
  if (req.url === "/healthz/relayer") {
    let status = 503;
    let body = JSON.stringify({ status: "unreachable" });
    if (RELAYER_URL) {
      try {
        const r = await fetch(`${RELAYER_URL}/healthz`, { signal: AbortSignal.timeout(5_000) });
        status = r.status === 200 ? 200 : 503;
        body = await r.text();
      } catch {
        // unreachable
      }
    } else body = JSON.stringify({ status: "disabled" });
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(body);
    return;
  }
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

// The bot: a long poll of its own, so a /start answers in seconds, not at the next five-minute cycle.
if (watchBot) {
  void (async () => {
    while (!stopping) {
      try {
        await watcher.onUpdates(await pollUpdates(watchBot.token, watcher.state.tgOffset, 25));
      } catch (e) {
        console.error("[watch] bot poll:", String(e).slice(0, 200));
        await new Promise((r) => setTimeout(r, 10_000));
      }
    }
  })();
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
