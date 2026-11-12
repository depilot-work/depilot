import { createServer } from "node:http";
import { existsSync, readdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { verifyTypedData, type Address } from "viem";
import { rpcUrlFor } from "./config.js";
import { AUTHORIZATION_STATE_ABI, BALANCE_OF_ABI, x402Gate } from "./watch/payment.js";
import { MAX_FEE_CEILING_WEI, RELAYER_CHAINS, type RelayerChainId } from "./relayer/chains.js";
import { makeRelayerClient, type FullRelayerClient } from "./relayer/client.js";
import { loadOrCreateKey, readKey } from "./relayer/key.js";
import { rotate } from "./relayer/rotate.js";
import { Relayer, type Limits } from "./relayer/service.js";
import { loadState, saveState } from "./relayer/store.js";
import { handleRelayer } from "./relayer/api.js";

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

function makeRelayerClients(): Map<number, FullRelayerClient> {
  const out = new Map<number, FullRelayerClient>();
  for (const chainId of RELAYER_CHAINS) {
    const rpc = rpcUrlFor(chainId, env, "RELAYER_RPC_URL_");
    if (rpc) out.set(chainId, makeRelayerClient(chainId, rpc.url));
  }
  return out;
}

const clients = makeRelayerClients();
const cmd = process.argv[2];

if (cmd === "rotate") {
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

const startedAt = Math.floor(Date.now() / 1000);
createServer((req, res) => void handleRelayer(req, res, { relayer, statusIntervalSec: STATUS_SEC, startedAt })).listen(PORT, () =>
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
