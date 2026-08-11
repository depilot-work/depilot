import { CHAIN_BY_ID, RPC_ENV_BY_CHAIN_ID } from "@config/chains";
import { deploymentAddresses } from "@/lib/contracts";
import { v4SubgraphUrl, V4_SUBGRAPH_IDS } from "@config/subgraphs";

// The probes behind GET /api/health. They answer the question the landing page cannot: not "did
// something respond" but "are the things this app reads from actually answering". A 200 from `/`
// says nothing — the page renders fine with a dead RPC and an empty pool index, which is the state
// task_056 lived in for months.
//
// Everything here takes its `fetch` and `env` as options so the tests drive the failure modes
// without a network or a mutated process.env.

export type HealthCheck = {
  name: string;
  ok: boolean;
  ms: number;
  /** A failing critical check degrades the service; a failing non-critical one is noise (testnets). */
  critical: boolean;
  detail?: string;
};

export type HealthStatus = "ok" | "degraded" | "fail";

export type HealthReport = {
  status: HealthStatus;
  /**
   * Names of the checks that did not pass — critical or not. `status` says how much that matters;
   * this says what broke.
   *
   * It sits second on purpose. JSON keeps insertion order, and the failing checks live at the END of
   * `checks` (the array is ordered by chain id, and the mainnets people actually watch sort last).
   * Anything that truncates the body — the 300-byte cut in the external synthetic checker, a log
   * line, a chat client — therefore ate exactly the answer. In the 2 h 25 min degraded episode of
   * 2026-08-11 the alert could not name the failed check for that reason, and nothing else had it
   * either. A field before `version` cannot be lost that way (task_060).
   */
  failed: string[];
  version: string;
  ms: number;
  checks: HealthCheck[];
};

export type ProbeOptions = {
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
  /** Per-probe budget. The whole endpoint must answer even when an upstream hangs. */
  timeoutMs?: number;
  now?: () => number;
  /**
   * Where a failing probe is reported. Injected so the suite does not write into the runner's output,
   * and so a caller can route these somewhere durable later.
   */
  log?: (line: string) => void;
};

const DEFAULT_TIMEOUT_MS = 4_000;

/** Chain used for the subgraph probe: Unichain is the app's primary and has a configured subgraph. */
const SUBGRAPH_PROBE_CHAIN = 130;

/** Chains whose RPC is worth probing: everything the proxy can route (config/chains.ts). */
export function probedChainIds(): number[] {
  return Object.keys(RPC_ENV_BY_CHAIN_ID)
    .map(Number)
    .sort((a, b) => a - b);
}

function isTestnet(chainId: number): boolean {
  return CHAIN_BY_ID[chainId]?.testnet === true;
}

/** Round-trip a probe, so a thrown timeout still produces a check rather than a 500. */
async function timed(
  name: string,
  critical: boolean,
  now: () => number,
  run: () => Promise<{ ok: boolean; detail?: string }>,
): Promise<HealthCheck> {
  const started = now();
  try {
    const { ok, detail } = await run();
    return { name, ok, ms: now() - started, critical, ...(detail ? { detail } : {}) };
  } catch (e) {
    const detail = e instanceof Error ? e.name : "failed";
    return { name, ok: false, ms: now() - started, critical, detail };
  }
}

type RpcResponse = { id?: number; result?: unknown; error?: { message?: string } };

/**
 * One batched JSON-RPC round-trip per chain: `eth_blockNumber` proves the upstream answers, and
 * `eth_getCode` at the chain's UniLens proves the addresses we ship in deployments.json are really
 * deployed there. A wrong or empty address is indistinguishable from a healthy chain otherwise —
 * the app just reads nothing.
 */
export async function probeChain(chainId: number, opts: ProbeOptions = {}): Promise<HealthCheck> {
  const { fetchImpl = fetch, env = process.env, timeoutMs = DEFAULT_TIMEOUT_MS, now = Date.now } = opts;
  const critical = !isTestnet(chainId);
  const name = `rpc:${chainId}`;

  return timed(name, critical, now, async () => {
    const envVar = RPC_ENV_BY_CHAIN_ID[chainId];
    const upstream = envVar ? env[envVar] : undefined;
    // The URL itself is a secret (it carries the provider key), so only the variable name is echoed.
    if (!upstream) return { ok: false, detail: `${envVar ?? "RPC"} not set` };

    const lens = deploymentAddresses(chainId).lens;
    const calls = [
      { jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] },
      ...(lens ? [{ jsonrpc: "2.0", id: 2, method: "eth_getCode", params: [lens, "latest"] }] : []),
    ];

    const res = await fetchImpl(upstream, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(calls),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, detail: `upstream HTTP ${res.status}` };

    const parsed: unknown = await res.json();
    const rows: RpcResponse[] = Array.isArray(parsed) ? (parsed as RpcResponse[]) : [parsed as RpcResponse];
    const block = rows.find((r) => r.id === 1);
    const code = rows.find((r) => r.id === 2);

    if (typeof block?.result !== "string") {
      return { ok: false, detail: block?.error?.message ?? "no block number" };
    }
    if (lens && (typeof code?.result !== "string" || code.result === "0x")) {
      return { ok: false, detail: `no code at lens ${lens}` };
    }
    return { ok: true, detail: `block ${Number(block.result)}` };
  });
}

/**
 * The Graph key reaching the container is not a given: until task_056 the deploy job wrote a
 * variable name nothing read, so discovery ran for months on the gateway fallback alone. Probing
 * the key is therefore probing a real, previously-lived failure.
 */
export async function probeSubgraph(opts: ProbeOptions = {}): Promise<HealthCheck> {
  const { fetchImpl = fetch, env = process.env, timeoutMs = DEFAULT_TIMEOUT_MS, now = Date.now } = opts;

  return timed("subgraph", true, now, async () => {
    if (!env.THEGRAPH_API_KEY) return { ok: false, detail: "THEGRAPH_API_KEY not set" };
    if (!V4_SUBGRAPH_IDS[SUBGRAPH_PROBE_CHAIN]) return { ok: false, detail: "no subgraph configured" };

    const url = v4SubgraphUrl(SUBGRAPH_PROBE_CHAIN, env.THEGRAPH_API_KEY);
    if (!url) return { ok: false, detail: "no subgraph url" };

    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "{ _meta { block { number } } }" }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, detail: `gateway HTTP ${res.status}` };

    const body = (await res.json()) as { data?: { _meta?: { block?: { number?: number } } } };
    const block = body.data?._meta?.block?.number;
    if (typeof block !== "number") return { ok: false, detail: "no _meta block" };
    return { ok: true, detail: `indexed to block ${block}` };
  });
}

/**
 * `fail` only when nothing critical answers — that is the one state the external synthetic checker
 * turns into a 🔴, and it has to mean "the product is unusable", not "one chain is flaky".
 */
export function aggregate(checks: HealthCheck[]): HealthStatus {
  const critical = checks.filter((c) => c.critical);
  if (critical.length === 0) return "ok";
  if (critical.every((c) => !c.ok)) return "fail";
  return critical.every((c) => c.ok) ? "ok" : "degraded";
}

/** Written into the runtime .env by the deploy job; "dev" everywhere else. */
export function buildVersion(env: Record<string, string | undefined> = process.env): string {
  return env.APP_COMMIT || "dev";
}

/**
 * One NDJSON line per failing probe, on stdout.
 *
 * Until task_060 a probe failure left no trace anywhere: `timed()` folds the exception into the
 * check result, and the container that saw the incident is gone at the next deploy. Volume is
 * bounded by the route's 30 s cache — at most one report, so at most six lines, per half minute —
 * which matters because the container's stdout is a 200k × 10 ring shared with everything the app
 * prints (docker-compose.yaml), and a chatty line would evict the evidence it is meant to leave.
 */
function defaultLog(line: string): void {
  console.warn(line);
}

export async function healthReport(opts: ProbeOptions = {}): Promise<HealthReport> {
  const { now = Date.now, env = process.env, log = defaultLog } = opts;
  const started = now();
  const checks = await Promise.all([
    ...probedChainIds().map((id) => probeChain(id, opts)),
    probeSubgraph(opts),
  ]);

  const version = buildVersion(env);
  const failed = checks.filter((c) => !c.ok);
  for (const c of failed) {
    log(
      JSON.stringify({
        evt: "health.probe.failed",
        name: c.name,
        critical: c.critical,
        ms: c.ms,
        detail: c.detail ?? null,
        version,
      }),
    );
  }

  return {
    status: aggregate(checks),
    failed: failed.map((c) => c.name),
    version,
    ms: now() - started,
    checks,
  };
}
