import { createServer } from "node:http";
import { existsSync, readdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { verifyTypedData, type Address } from "viem";
import { hostOf, rpcUrlFor } from "./config.js";
import { AUTHORIZATION_STATE_ABI, BALANCE_OF_ABI, x402Gate } from "./watch/payment.js";
import { MAX_FEE_CEILING_WEI, RELAYER_CHAINS, type RelayerChainId } from "./relayer/chains.js";
import { makeRelayerClient, type FullRelayerClient } from "./relayer/client.js";
import { loadOrCreateKey, readKey } from "./relayer/key.js";
import { rotate } from "./relayer/rotate.js";
import { Relayer, type Limits } from "./relayer/service.js";
import { loadState, saveState } from "./relayer/store.js";
import { handleRelayer } from "./relayer/api.js";
import { EXECUTOR_CHAINS, EXEC_MAX_FEE_CEILING_WEI } from "./executor/guard.js";
import { Executor, DEFAULT_EXECUTOR_LIMITS } from "./executor/service.js";
import { loadExecutorState, saveExecutorState } from "./executor/store.js";
import { executorJudge } from "./executor/judge.js";
import mcpPackage from "../mcp/package.json" with { type: "json" };

/**
 * lp-relayer (task_249, stage 2) — the one process in this image that holds a key. Third entry point of
 * the lp-insight image (`command: ["node", "relayer.mjs"]`), its own container `lp_relayer_prod` on an
 * internal network with no route in from outside. See relayer/service.ts for the flow and
 * relayer/sign.ts for what it will sign.
 *
 *   node relayer.mjs            serve
 *   node relayer.mjs rotate     move to a new key (see relayer/rotate.ts)
 *   node relayer.mjs unpause <chainId>   lift a circuit-breaker pause (picked up within a status tick)
 *   node relayer.mjs address    print the address and exit
 */

const env = process.env;
const num = (k: string, d: number) => (env[k] !== undefined && env[k] !== "" && Number.isFinite(Number(env[k])) ? Number(env[k]) : d);

const KEY_FILE = env.RELAYER_KEY_FILE ?? "/keys/relayer.key";
const STATE_FILE = env.RELAYER_STATE_FILE ?? "/data/relayer-state.json";
const DATA_DIR = dirname(STATE_FILE);
const LOCK_FILE = join(DATA_DIR, "rotating");
const PORT = num("RELAYER_PORT", 8790);
const STATUS_SEC = Math.min(120, Math.max(60, num("RELAYER_STATUS_SEC", 90)));
const PUBLIC_BASE = (env.INSIGHT_PUBLIC_URL?.trim() || "https://unisafe.envelop.is").replace(/\/$/, "");
const INSIGHT_URL = (env.INSIGHT_URL?.trim() || "http://lp_insight_prod:8787").replace(/\/$/, "");

const maxFeeCeiling = (chainId: RelayerChainId): bigint => {
  const g = env[`RELAYER_MAX_FEE_GWEI_${chainId}`];
  return g && Number(g) > 0 ? BigInt(Math.round(Number(g) * 1e9)) : MAX_FEE_CEILING_WEI[chainId];
};

// Creations run on RELAYER_CHAINS; the cloud executor (task_273) also on Ethereum mainnet (RELAYER_RPC_URL_1).
const rpcUrls = new Map<number, { url: string; fallback?: string }>();
function makeRelayerClients(): Map<number, FullRelayerClient> {
  const out = new Map<number, FullRelayerClient>();
  for (const chainId of new Set<number>([...RELAYER_CHAINS, ...EXECUTOR_CHAINS])) {
    const rpc = rpcUrlFor(chainId, env, "RELAYER_RPC_URL_");
    if (!rpc) continue;
    rpcUrls.set(chainId, { url: rpc.url, fallback: rpc.fallback });
    out.set(chainId, makeRelayerClient(chainId, rpc.url, undefined, rpc.fallback));
    // Host only: the path carries the key.
    if (rpc.fallback) console.log(`[rpc] relayer ${chainId} ${rpc.from} → fallback via ${hostOf(rpc.fallback)}`);
  }
  return out;
}

const clients = makeRelayerClients();
const cmd = process.argv[2];

if (cmd === "rotate") {
  // The cloud executor's mandates name this key as the managers' operator: a new key stops every one of them
  // until each owner allows the new address. Refuse unless asked for explicitly (task_273).
  const active = Object.values(loadExecutorState(join(DATA_DIR, "executor-state.json")).mandates).filter((m) => !m.revokedAt && !m.stopped && m.expiresAt > Date.now() / 1000).length;
  if (active && process.argv[3] !== "--force") {
    console.error(`rotation refused: ${active} active executor mandate(s) name this key as operator; each owner would have to allow the new key. Re-run with --force to rotate anyway.`);
    process.exit(2);
  }
  try {
    const r = await rotate({ keyFile: KEY_FILE, stateFile: STATE_FILE, lockFile: LOCK_FILE, clients });
    console.log(JSON.stringify(r));
    process.exit(0);
  } catch (e) {
    console.error(`rotation failed: ${(e as Error).message}`);
    process.exit(1);
  }
}
if (cmd === "address") {
  console.log(readKey(KEY_FILE).address);
  process.exit(0);
}
if (cmd === "unpause") {
  const id = Number(process.argv[3]);
  if (!RELAYER_CHAINS.includes(id as RelayerChainId)) {
    console.error(`usage: node relayer.mjs unpause <${RELAYER_CHAINS.join("|")}>`);
    process.exit(2);
  }
  // A flag file the running service picks up — it owns the state file, this process must not write it.
  const { writeFileSync } = await import("node:fs");
  writeFileSync(join(DATA_DIR, `unpause-${id}`), "");
  console.log(`unpause requested for chain ${id}; the service lifts it within ${STATUS_SEC}s`);
  process.exit(0);
}

// ─────────────────────────── serve ───────────────────────────

const key = loadOrCreateKey(KEY_FILE);
console.log(`[relayer] ${key.created ? "generated a new key" : "key loaded"}: ${key.account.address}`);

const state = loadState(STATE_FILE);
const save = () => saveState(STATE_FILE, state);

const payTo = env.RELAYER_PAY_TO && /^0x[0-9a-fA-F]{40}$/.test(env.RELAYER_PAY_TO) ? (env.RELAYER_PAY_TO as Address) : undefined;
if (payTo && payTo.toLowerCase() === key.account.address.toLowerCase()) {
  console.error("[relayer] RELAYER_PAY_TO is the relayer's own address — USDC must not pile up on the hot key; refusing payments");
}
const networks = (env.RELAYER_X402_NETWORKS ?? "eip155:8453,eip155:42161").split(",").map((x) => x.trim()).filter(Boolean);
const facilitatorUrl = env.RELAYER_X402_FACILITATOR ?? "https://api.cdp.coinbase.com/platform/v2/x402";
const cdp = env.CDP_API_KEY_ID && env.CDP_API_KEY_SECRET ? { keyId: env.CDP_API_KEY_ID, keySecret: env.CDP_API_KEY_SECRET } : undefined;
const clientOfNetwork = (network: string) => clients.get(Number(network.split(":")[1]));
const gate =
  payTo && payTo.toLowerCase() !== key.account.address.toLowerCase() && (cdp || env.RELAYER_X402_FACILITATOR)
    ? x402Gate({
        priceUsdc: 0,
        payTo,
        networks,
        facilitatorUrl,
        cdp,
        authorizationUsed: async (network, asset, from, nonce) => {
          const c = clientOfNetwork(network);
          return c ? (await c.readContract({ address: asset, abi: AUTHORIZATION_STATE_ABI, functionName: "authorizationState", args: [from, nonce] })) === true : false;
        },
        verifyTypedData: async (network, args) => {
          if (await verifyTypedData(args).catch(() => false)) return true;
          const c = clientOfNetwork(network);
          return c ? c.raw.verifyTypedData(args as never) : false;
        },
        balanceOf: async (network, asset, owner) => {
          const c = clientOfNetwork(network);
          if (!c) throw new Error(`no client for ${network}`);
          return (await c.readContract({ address: asset, abi: BALANCE_OF_ABI, functionName: "balanceOf", args: [owner] })) as bigint;
        },
      })
    : undefined;

const limits: Partial<Limits> = {
  quoteTtlSec: num("RELAYER_QUOTE_TTL_SEC", 120),
  minUsdc: num("RELAYER_MIN_USDC", 0.1),
  markup: num("RELAYER_MARKUP", 1.5),
  reserveCreations: num("RELAYER_RESERVE_CREATIONS", 1),
  perHourPerChain: num("RELAYER_MAX_PER_HOUR", 20),
  perOwnerPerDay: num("RELAYER_MAX_PER_OWNER_DAY", 5),
  perPayerPerDay: num("RELAYER_MAX_PER_PAYER_DAY", 10),
  dailyGasWei: BigInt(Math.round(num("RELAYER_DAILY_GAS_ETH", 0.01) * 1e9)) * 10n ** 9n,
  breakerReverts: num("RELAYER_BREAKER_REVERTS", 3),
  pauseSec: num("RELAYER_PAUSE_SEC", 6 * 3600),
};

const relayer = new Relayer({
  account: key.account,
  clients,
  gate,
  payTo,
  paymentNetworks: networks,
  state,
  save,
  strategies: { publicBase: PUBLIC_BASE },
  ethUsdFallback: async (chainId) => {
    const r = await fetch(`${INSIGHT_URL}/v2/prices/${chainId}?tokens=0x0000000000000000000000000000000000000000`, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return undefined;
    const j = (await r.json()) as { native?: { usd?: number } };
    return j.native?.usd;
  },
  limits,
  maxFeeCeiling,
  publicBase: PUBLIC_BASE,
  frozen: () => (existsSync(LOCK_FILE) ? "a key rotation is in progress" : undefined),
});

console.log(
  `[relayer] chains ${RELAYER_CHAINS.map((c) => `${c}:${clients.has(c) ? "rpc" : "NO RPC"}`).join(" ")}, ` +
    `payments ${gate ? `x402 on ${networks.join(",")} → ${payTo}` : "OFF (RELAYER_PAY_TO / CDP_API_KEY_* not set) — quotes only"}, ` +
    `min ${limits.minUsdc} USDC, markup ×${limits.markup}`,
);

// ─────────────────────────── the cloud executor (task_273) ───────────────────────────
const EXECUTOR_ON = env.EXECUTOR_ENABLED === "1";
const EXEC_STATE_FILE = join(DATA_DIR, "executor-state.json");
const execState = loadExecutorState(EXEC_STATE_FILE);
const execInterval = Math.max(2, num("EXECUTOR_INTERVAL_MIN", DEFAULT_EXECUTOR_LIMITS.intervalMin));
// The judge: the site's chain — Claude (ANTHROPIC_API_KEY, LLM_PRIMARY=anthropic) first, llm.env's provider (Kimi) after.
const judgeCalls = num("EXECUTOR_LLM_CALLS_PER_DAY", 24);
const judgeName = executorJudge({ env, maxCallsPerDay: judgeCalls })?.name ?? "rules";
const executor = EXECUTOR_ON
  ? new Executor({
      account: key.account,
      clients,
      rpcUrls,
      workers: relayer.workers,
      state: execState,
      save: () => saveExecutorState(EXEC_STATE_FILE, execState),
      gate,
      payTo,
      paymentNetworks: networks,
      publicBase: PUBLIC_BASE,
      dataDir: join(DATA_DIR, "executor"),
      insightOrigin: INSIGHT_URL,
      monitorUrl: (env.WATCH_API_URL?.trim() || "http://lp_monitor_prod:8788").replace(/\/$/, ""),
      packageVersion: mcpPackage.version,
      // Rules decide; what they hand a judge goes to the model chain (task_273: rules + LLM judge).
      makeJudge: (notify) => executorJudge({ env, maxCallsPerDay: judgeCalls, notify })?.brain ?? null,
      bundledStrategiesDir: env.EXECUTOR_BUNDLED_STRATEGIES ?? join(dirname(new URL(import.meta.url).pathname), "strategies"),
      ethUsdFallback: async (chainId) => {
        const r = await fetch(`${INSIGHT_URL}/v2/prices/${chainId}?tokens=0x0000000000000000000000000000000000000000`, { signal: AbortSignal.timeout(10_000) });
        if (!r.ok) return undefined;
        const j = (await r.json()) as { native?: { usd?: number } };
        return j.native?.usd;
      },
      maxFeeCeiling: (chainId) => {
        const g = env[`EXECUTOR_MAX_FEE_GWEI_${chainId}`];
        return g && Number(g) > 0 ? BigInt(Math.round(Number(g) * 1e9)) : EXEC_MAX_FEE_CEILING_WEI[chainId];
      },
      limits: {
        markup: num("EXECUTOR_MARKUP", 1.5),
        minTopupUsdc: num("EXECUTOR_MIN_TOPUP_USDC", 2),
        maxTopupUsdc: num("EXECUTOR_MAX_TOPUP_USDC", 200),
        intervalMin: execInterval,
      },
      frozen: () => (existsSync(LOCK_FILE) ? "a key rotation is in progress" : undefined),
    })
  : undefined;
console.log(
  `[relayer] cloud executor ${executor ? `ON: chains ${EXECUTOR_CHAINS.map((c) => `${c}:${rpcUrls.has(c) ? "rpc" : "NO RPC"}`).join(" ")}, every ${execInterval} min, judge ${judgeName}, ${Object.keys(execState.mandates).length} mandate(s)` : "OFF (EXECUTOR_ENABLED=1 to run it)"}`,
);
if (executor) {
  const execTick = async () => {
    try {
      const r = await executor.pass();
      if (r.ran) console.log(`[executor] pass: ${r.ran} manager(s), ${r.sent} sent`);
    } catch (e) {
      console.error("[executor] pass failed:", e);
    }
  };
  setTimeout(() => void execTick(), 30_000);
  setInterval(() => void execTick(), execInterval * 60_000);
}

const startedAt = Math.floor(Date.now() / 1000);
createServer((req, res) => void handleRelayer(req, res, { relayer, executor, statusIntervalSec: STATUS_SEC, startedAt })).listen(PORT, () =>
  console.log(`[relayer] listening on :${PORT} (internal network only)`),
);

async function tick() {
  // After a restart, finish what was in flight before anything new takes a nonce.
  for (const w of relayer.workers.values()) void w.recover().catch((e) => console.error("[relayer] recover:", e));
  for (const f of readdirSync(DATA_DIR).filter((x) => /^unpause-\d+$/.test(x))) {
    relayer.unpause(Number(f.slice(8)));
    unlinkSync(join(DATA_DIR, f));
    console.log(`[relayer] chain ${f.slice(8)} unpaused by hand`);
  }
  try {
    const s = await relayer.refreshStatus();
    console.log(`[relayer] status ${s.chains.map((c) => `${c.chainId}:${c.status}/${c.capacity}`).join(" ")}`);
  } catch (e) {
    console.error("[relayer] status failed:", e);
  }
  // A rotation swapped the key file: exit, and come back on the new key (restart: always).
  try {
    if (!existsSync(LOCK_FILE) && readKey(KEY_FILE).address !== key.account.address && ![...relayer.workers.values()].some((w) => w.busy)) {
      console.log("[relayer] the key file holds a new key (rotation): restarting on it");
      process.exit(0);
    }
  } catch {
    // a half-rotated directory: wait for the next tick
  }
}

for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => process.exit(0));
await tick();
setInterval(() => void tick(), STATUS_SEC * 1000);
