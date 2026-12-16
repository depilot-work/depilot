import { createPublicClient, fallback, http, type Address } from "viem";
import { CHAIN_BY_ID, RPC_ENV_BY_CHAIN_ID } from "@config/chains";
import { factoryFromBlock } from "@/lib/contracts";
import type { HistoryClient } from "@/lib/data/positionHistory";
import type { LogClient } from "@/lib/data/logScan";

/**
 * Everything this service needs, entirely from the environment.
 *
 * Nothing here is a secret except the database URL, and that one is read from the environment rather
 * than a config file on purpose: it is the only credential in the process, and the process has no other
 * reason to touch the filesystem. There is no keystore, no signer, no private key — by construction,
 * not by omission. This service can be wrong; it cannot spend anything.
 */

/** chainId → Postgres schema. One schema per network, because the sink runs one process per network. */
const DEFAULT_SCHEMAS: Record<number, string> = {
  1: "eth",
  130: "uni",
  8453: "base",
  42161: "arb",
};

export type Config = {
  port: number;
  /** Absent means the index is simply not available and every read starts at the oracle. */
  index?: {
    /** Shared with the sink and read with libpq's meaning — see indexDb.ts for why that is not a detail. */
    dsn: string;
    /** A PEM file to verify the server's certificate against, when it signs its own. */
    caFile?: string;
  };
  schemas: Record<number, string>;
  oracle: { enabled: boolean; baseUrl: string };
  /** Falling back to a log scan is expensive; it is on by default but can be turned off outright. */
  chainScan: boolean;
  /**
   * How stale the index may be and still answer, in SECONDS of chain time. Blocks would need a
   * different number per chain to mean the same thing — 600 blocks is ten minutes on Ethereum and ten
   * minutes' worth is 600 blocks on Unichain only by coincidence.
   */
  maxIndexLagSeconds: number;
  chains: number[];
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // INSIGHT_SCHEMAS=42161:arb,8453:base is the whole list, not an overlay on the defaults above. It
  // has to replace them: the block quota decides what is affordable to index, so a deployment needs to
  // say "these chains and no others" — and merging could only ever add a chain or rename its schema,
  // never drop one. That is not a nuance. A chain left in the map points at a schema that still holds
  // rows from an earlier backfill, the index answers from them, and the cascade stops there instead of
  // reaching the source that is actually current.
  const declared = (env.INSIGHT_SCHEMAS ?? "").trim();
  const schemas: Record<number, string> = declared ? {} : { ...DEFAULT_SCHEMAS };
  for (const pair of declared.split(",").filter(Boolean)) {
    const [id, name] = pair.split(":");
    if (id && name && Number.isFinite(Number(id))) schemas[Number(id)] = name.trim();
  }

  const dsn = env.SINK_DSN?.trim();
  const caFile = env.INSIGHT_PG_CA_FILE?.trim();

  return {
    port: Number(env.PORT ?? 8787),
    index: dsn ? { dsn, caFile: caFile || undefined } : undefined,
    schemas,
    oracle: {
      enabled: env.INSIGHT_ORACLE_ENABLED !== "false",
      baseUrl: env.ENVELOP_API_URL?.trim() || "https://api.envelop.is",
    },
    chainScan: env.INSIGHT_CHAIN_SCAN !== "false",
    // Ten minutes by default: long enough that a slow segment or a restart does not bounce every read
    // onto the oracle, short enough that a person who just sent a transaction is not told it never
    // happened. A sink that stops is caught in minutes rather than whenever someone notices.
    maxIndexLagSeconds: Number(env.INSIGHT_MAX_LAG_SECONDS ?? 600),
    chains: Object.keys(CHAIN_BY_ID).map(Number),
  };
}

/**
 * A viem client per chain, or nothing when that chain has no RPC configured.
 *
 * The chain objects from the frontend point their default transport at `/api/rpc/<id>`, a browser-only
 * proxy route that does not exist in a headless process — so the URL is always overridden here. The same
 * trap the MCP server hit.
 *
 * Typed as the two structural interfaces the readers actually use, not as viem's client. Building
 * clients from a heterogeneous record of chains gives each one a different instantiation of viem's
 * generics, and a `Map` of them does not typecheck — the union of block types alone runs to pages of
 * diagnostics. The narrow shape is also the honest one: nothing here needs a client, it needs
 * `getLogs` and three friends.
 */
export type ReadClient = HistoryClient & LogClient;

export type ClientOptions = {
  /**
   * A per-process variable read before the shared one: `${overridePrefix}<chainId>`, e.g.
   * `MONITOR_RPC_URL_42161`. Lets one consumer move to its own provider key without touching the
   * variable the site and the other services read (task_176). Unset ⇒ the shared variable, as before.
   */
  overridePrefix?: string;
  /** Base of viem's exponential retry backoff. viem's 150 ms lands a 429 retry in the same RPS window. */
  retryDelayMs?: number;
  /** The `fetch` a chain's transport uses — the monitor's pacing gate and counters (task_176). */
  fetchFor?: (chainId: number) => typeof fetch | undefined;
};

/**
 * Which variable a chain's RPC URL came from, and the URL — or nothing — plus the reserve endpoint
 * (task_275): `<shared>_FALLBACK`, e.g. `ARBITRUM_RPC_URL_FALLBACK`, the same variable the site's proxy
 * reads. It backs up whichever URL won, the per-process override included. Exported for the tests.
 */
export function rpcUrlFor(
  chainId: number,
  env: NodeJS.ProcessEnv,
  overridePrefix?: string,
): { url: string; from: string; fallback?: string } | undefined {
  const own = overridePrefix ? `${overridePrefix}${chainId}` : undefined;
  const shared = RPC_ENV_BY_CHAIN_ID[chainId];
  const reserve = shared ? env[`${shared}_FALLBACK`] || undefined : undefined;
  const pick = own && env[own] ? { url: env[own] as string, from: own } : shared && env[shared] ? { url: env[shared] as string, from: shared } : undefined;
  if (!pick) return undefined;
  return reserve && reserve !== pick.url ? { ...pick, fallback: reserve } : pick;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "upstream";
  }
}

export function makeClients(env: NodeJS.ProcessEnv = process.env, opts: ClientOptions = {}): Map<number, ReadClient> {
  const clients = new Map<number, ReadClient>();
  for (const [id, chain] of Object.entries(CHAIN_BY_ID)) {
    const chainId = Number(id);
    const rpc = rpcUrlFor(chainId, env, opts.overridePrefix);
    if (!rpc) continue;
    const fetchFn = opts.fetchFor?.(chainId);
    const httpOpts = (retryCount?: number) => ({
      ...(opts.retryDelayMs !== undefined ? { retryDelay: opts.retryDelayMs } : {}),
      ...(retryCount !== undefined ? { retryCount } : {}),
      ...(fetchFn ? { fetchFn } : {}),
    });
    // With a reserve, the primary gets one retry instead of viem's three: a key that is out of requests
    // stays out for minutes, and three backoffs on it are seconds of every read spent before the reserve
    // is even asked. viem's `fallback` keeps the order (no ranking) and moves on for anything but a
    // deterministic error — a revert is not retried on another provider.
    const transport = rpc.fallback
      ? fallback([http(rpc.url, httpOpts(1)), http(rpc.fallback, httpOpts())], { rank: false })
      : http(rpc.url, httpOpts());
    // Host only: the path carries the key.
    if (rpc.fallback) console.log(`[rpc] ${chainId} ${rpc.from} → fallback via ${hostOf(rpc.fallback)}`);
    clients.set(chainId, createPublicClient({ chain, transport }) as unknown as ReadClient);
  }
  return clients;
}

/** No position can predate the factory, so a scan can start there instead of at genesis. */
export function fromBlockFor(chainId: number): bigint {
  try {
    return BigInt(factoryFromBlock(chainId) ?? 0);
  } catch {
    return 0n;
  }
}

export function isAddress(v: string): v is Address {
  return /^0x[0-9a-fA-F]{40}$/.test(v);
}

/**
 * Nominal seconds per block, per chain — the conversion from a staleness budget in time to one in
 * blocks. Approximate on purpose: this decides when to prefer a source, not what to show a user, and
 * a chain drifting from its nominal rate moves the threshold by minutes, not by hours.
 *
 * The ledger depends on it more tightly (task_295): its "scanning" budget is five minutes in blocks,
 * and that must stay above what the chain produces during one scanner pause at head (60 s). Base runs
 * at ~0.2 s per block; a nominal 2 s made the budget 160 blocks, under one pause, so a healthy ledger
 * answered "scanning" half of every minute. Measure the real rate before changing a value here.
 */
const BLOCK_SECONDS: Record<number, number> = {
  1: 12,
  130: 1,
  1301: 1,
  8453: 0.2,
  42161: 0.25,
};

export function maxLagBlocks(chainId: number, seconds: number): number | undefined {
  const per = BLOCK_SECONDS[chainId];
  return per ? Math.max(1, Math.round(seconds / per)) : undefined;
}
