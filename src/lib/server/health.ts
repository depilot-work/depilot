import { CHAIN_BY_ID, RPC_ENV_BY_CHAIN_ID } from "@config/chains";
import { deploymentAddresses } from "@/lib/contracts";
import { v4SubgraphUrl, V4_SUBGRAPH_IDS } from "@config/subgraphs";
import { GATEWAY_CHAINS, POOLS_REVALIDATE_SECONDS } from "@config/discovery";
import { recentPoolFetchError } from "@/lib/data/poolCache";
import { GATEWAY_STALE_MS, gatewayStale } from "@/lib/data/gatewayPrices";
import { hostOf, throttleDelayMs, upstreamsFor } from "@/lib/server/rpcUpstream";
import { fetchShelf, shelfFreshness } from "@/lib/data/thinkTank";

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
  /**
   * A reserve source (task_189): The Graph subgraphs, kept configured but used only when the Uniswap
   * gateway has no answer. Always `ok: true` — a reserve that is off or failing is the expected state
   * (the key is unpaid since 2026-10-22), so it must not reach `failed[]`, the log, or the synthetic
   * checker's non-critical alarm. Its state is in `detail`: `reserve: indexed to block N`,
   * `reserve, off: …` (no key / key refused) or `reserve, failing: …`.
   */
  reserve?: true;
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

/**
 * The discovery probe gets its own, longer budget.
 *
 * `/api/pools/<chain>` is cached for an hour (POOLS_REVALIDATE_SECONDS), so it is a serialization
 * almost always — but the first call after a deploy misses that cache and runs real discovery
 * upstream, which does not fit in 4 s. With the shared budget, every deploy would have produced a
 * spurious `degraded` on the first probe: precisely the alert-that-means-nothing this task exists to
 * remove. The container HEALTHCHECK allows 20 s, so this still leaves room.
 */
const DISCOVERY_TIMEOUT_MS = 8_000;

/** Where the discovery probe asks the app about itself. The container listens on 0.0.0.0:$PORT. */
function selfOrigin(env: Record<string, string | undefined>): string {
  return `http://127.0.0.1:${env.PORT || "3000"}`;
}

/** Chains whose RPC is worth probing: everything the proxy can route (config/chains.ts). */
export function probedChainIds(): number[] {
  return Object.keys(RPC_ENV_BY_CHAIN_ID)
    .map(Number)
    .sort((a, b) => a - b);
}

function isTestnet(chainId: number): boolean {
  return CHAIN_BY_ID[chainId]?.testnet === true;
}

/** Chains with a configured V4 subgraph (config/subgraphs.ts) — Unichain, Base, Ethereum, Arbitrum since task_106. */
export function subgraphChainIds(): number[] {
  return Object.keys(V4_SUBGRAPH_IDS)
    .map(Number)
    .sort((a, b) => a - b);
}

/**
 * Chains whose pool discovery is probed. Mainnets only: a testnet legitimately has nothing to
 * discover (Unichain Sepolia answers `source: "empty"`), and a check that can only fail is an alarm
 * that trains people to ignore alarms.
 */
export function discoveryChainIds(): number[] {
  return probedChainIds().filter((id) => !isTestnet(id));
}

/** `TimeoutError` for an aborted fetch — a DOMException, which is not `instanceof Error` everywhere. */
function errorName(e: unknown): string {
  const name = (e as { name?: unknown } | null)?.name;
  return typeof name === "string" && name ? name : "failed";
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
    return { name, ok: false, ms: now() - started, critical, detail: errorName(e) };
  }
}

type RpcResponse = { id?: number; result?: unknown; error?: { code?: number; message?: string } };

/**
 * How old the newest block may be before the chain counts as stuck, in seconds (task_246). Generous
 * against ordinary pauses: mainnet slots are 12 s and a missed slot or two is normal; the L2s produce a
 * block every 1–2 s. On 2026-11-10 the mainnet node sat on one block for four hours while
 * `eth_blockNumber` kept answering and this probe called it healthy.
 */
export const HEAD_MAX_AGE_SECONDS: Record<number, number> = { 1: 120, 130: 60, 8453: 60, 42161: 60, 1301: 300 };
const DEFAULT_HEAD_MAX_AGE_SECONDS = 120;

/** The `latest` block as `eth_getBlockByNumber` returns it, or undefined when the row lacks it. */
function headOf(row: RpcResponse | undefined): { number: number; timestamp: number } | undefined {
  const b = row?.result as { number?: unknown; timestamp?: unknown } | null | undefined;
  if (!b || typeof b !== "object" || typeof b.number !== "string" || typeof b.timestamp !== "string") return undefined;
  const number = Number(b.number);
  const timestamp = Number(b.timestamp);
  return Number.isFinite(number) && Number.isFinite(timestamp) ? { number, timestamp } : undefined;
}

/** A row that carried what was asked: an error, a string result, or a block with its timestamp. */
function rowAnswered(r: RpcResponse): boolean {
  if (typeof r.id !== "number") return false;
  if (r.error || typeof r.result === "string") return true;
  return headOf(r) !== undefined;
}

/**
 * A JSON-RPC row that says "not now" rather than "no": the provider's per-second limit inside an
 * HTTP 200. QuickNode answers -32007 ("request limit reached"), others -32005/-32029 or a plain
 * 429 in the code; the message is the more stable signal across providers. Retried like HTTP 429.
 */
function isThrottleError(error: RpcResponse["error"] | undefined): boolean {
  if (!error) return false;
  if ([-32005, -32007, -32029, 429].includes(error.code ?? 0)) return true;
  return /rate.?limit|request limit|too many|capacity|quota|throttl/i.test(error.message ?? "");
}

/**
 * One batched JSON-RPC round-trip per chain: `eth_getBlockByNumber("latest")` proves the upstream
 * answers AND that its head moves — the block's age is held to HEAD_MAX_AGE_SECONDS and block 0 is
 * never healthy (task_246) — and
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
    const { primary: upstream, fallback } = envVar ? upstreamsFor(envVar, env) : {};
    // The URL itself is a secret (it carries the provider key), so only the variable name is echoed.
    if (!upstream) return { ok: false, detail: `${envVar ?? "RPC"} not set` };

    const lens = deploymentAddresses(chainId).lens;
    const calls = [
      { jsonrpc: "2.0", id: 1, method: "eth_getBlockByNumber", params: ["latest", false] },
      ...(lens ? [{ jsonrpc: "2.0", id: 2, method: "eth_getCode", params: [lens, "latest"] }] : []),
    ];

    const judge = (a: RpcAttempt, host: string): { ok: boolean; detail: string } => {
      const retried = a.first ? ` (${host}, 2 attempts, first: ${a.first})` : "";
      if (!a.res.ok) return { ok: false, detail: `upstream HTTP ${a.res.status}${retried}` };
      const block = a.rows.find((r) => r.id === 1);
      const code = a.rows.find((r) => r.id === 2);
      const head = headOf(block);
      if (!head) {
        return { ok: false, detail: `${rpcRowDetail("eth_getBlockByNumber", block)}${retried}` };
      }
      if (lens) {
        if (typeof code?.result !== "string") {
          return { ok: false, detail: `${rpcRowDetail("eth_getCode", code)}${retried}` };
        }
        if (code.result === "0x") return { ok: false, detail: `no code at lens ${lens}` };
      }
      // A node that rolled back to genesis answers block 0 quickly and cheerfully (2026-11-11).
      if (head.number === 0) return { ok: false, detail: `head block 0: node is not synced${retried}` };
      const age = Math.round(now() / 1000 - head.timestamp);
      const maxAge = HEAD_MAX_AGE_SECONDS[chainId] ?? DEFAULT_HEAD_MAX_AGE_SECONDS;
      if (age > maxAge) return { ok: false, detail: `head ${head.number} is ${age}s old (limit ${maxAge}s)${retried}` };
      return { ok: true, detail: `block ${head.number}${retried}` };
    };

    // The hostname is not the secret — the path is. Naming it is what lets a 429 from one provider
    // be told from a stall at another (task_062).
    const host = hostOf(upstream);
    const primary = await attemptRpc(fetchImpl, upstream, calls, timeoutMs);
    const verdict = judge(primary, host);

    // The primary still says "too many requests" after the retry, and a fallback is configured: the
    // proxy would serve users from it (rpc/[chainId]/route.ts), so the probe asks the same question of
    // it. The detail names both, so a green check never hides that the primary was refusing (task_176).
    if (!verdict.ok && fallback && isThrottled(primary, calls.length)) {
      const fhost = hostOf(fallback);
      const viaFallback = judge(await attemptRpc(fetchImpl, fallback, calls, timeoutMs), fhost);
      return { ok: viaFallback.ok, detail: `${viaFallback.detail}; via fallback ${fhost}, primary: ${verdict.detail}` };
    }
    return verdict;
  });
}

type RpcAttempt = { res: Response; rows: RpcResponse[]; first?: string };

/**
 * One batched round-trip to one upstream, with one retry after a short pause, and only for what looks
 * like the upstream blinking: a timeout, a network error, a 5xx or a 429. Base did this four times in a
 * day — every time a stall to the full 4000 ms budget while the public RPC answered in 200 ms — and each
 * one was an alert and a synthetic FAIL (task_062). "The provider blinked" stops being an alert; "the
 * provider is down" stays one, and says it took two attempts to conclude that. The budget is not raised:
 * 4000 ms against a 70 ms norm is not tight, and a bigger budget only postpones the same alert.
 *
 * The same blink also arrives as HTTP 200 with the limit error INSIDE a batch row: the provider let
 * `eth_blockNumber` through and refused `eth_getCode` a millisecond later, or dropped the row altogether.
 * On 2026-09-17 that read as "no code at lens" eleven times in 1.5 h — five 🔴/✅ pairs for a contract
 * that never moved — because the row check only knew `result` (task_117). A throttled or missing row is
 * retried like a 429; only a literal "0x" is "no code".
 *
 * A throttle is retried after a full provider RPS window, not 300 ms (task_176): on 2026-10-18 both
 * attempts of every probe landed inside the same one-second burst from a neighbour on the shared key, and
 * the retry 300 ms later was refused for the same reason the first one was.
 */
async function attemptRpc(fetchImpl: typeof fetch, url: string, calls: unknown[], timeoutMs: number): Promise<RpcAttempt> {
  let first: string | undefined;
  let res: Response;
  let rows: RpcResponse[] = [];
  for (let attempt = 1; ; attempt++) {
    let delay = RPC_RETRY_DELAY_MS;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(calls),
        signal: AbortSignal.timeout(timeoutMs),
      });
      rows = [];
      if (!res.ok) {
        if (attempt > 1 || !(res.status >= 500 || res.status === 429)) break;
        first = `HTTP ${res.status}`;
        if (res.status === 429) delay = throttleDelayMs(res.headers?.get?.("retry-after"));
      } else {
        const parsed: unknown = await res.json();
        rows = Array.isArray(parsed) ? (parsed as RpcResponse[]) : [parsed as RpcResponse];
        const throttled = throttledRow(rows, calls.length);
        if (!throttled || attempt > 1) break;
        first = throttled;
        delay = throttleDelayMs(undefined);
      }
    } catch (e) {
      if (attempt > 1) throw e;
      first = e instanceof Error ? e.name : "failed";
    }
    await new Promise((r) => setTimeout(r, delay));
  }
  return { res, rows, first };
}

/** The attempt ended refused for rate, not for anything a second provider would answer differently. */
function isThrottled(a: RpcAttempt, expected: number): boolean {
  return a.res.status === 429 || (a.res.ok && throttledRow(a.rows, expected) !== undefined);
}

const RPC_RETRY_DELAY_MS = 300;

/**
 * What a batch that came back HTTP 200 still owes us: every row answered, none of them a limit
 * error. Returns the reason to retry, in the shape `first:` shows, or undefined when the batch is
 * complete — a real error row (wrong method, bad params) is not retried, it is reported.
 */
function throttledRow(rows: RpcResponse[], expected: number): string | undefined {
  const limited = rows.find((r) => isThrottleError(r.error));
  if (limited) return `rpc ${limited.error?.code ?? "error"}`;
  // A block row without its timestamp is a missing row, not health (task_246).
  const answered = rows.filter(rowAnswered).length;
  if (answered < expected) return `${answered}/${expected} rows`;
  return undefined;
}

/** A row that did not carry a result, named by what it did carry — never "no code" or "no block". */
function rpcRowDetail(method: string, row: RpcResponse | undefined): string {
  if (!row) return `${method}: no row in batch response`;
  if (row.error) return `${method}: rpc ${row.error.code ?? "error"} ${row.error.message ?? ""}`.trimEnd();
  if (row.result !== undefined && row.result !== null) return `${method}: malformed result`;
  return `${method}: no result`;
}


/**
 * A gateway error message, compacted into something that fits a check `detail`.
 *
 * The gateway answers HTTP 200 with GraphQL `errors` when no indexer can serve the subgraph, and the
 * message names the reason: `bad indexers: {0x…: Unavailable(no status: indexer not available),
 * 0x…: BadResponse(no attestation: indexing_error)}`. Before task_061 all of that arrived as the
 * single word "no _meta block", and telling "the gateway refused" from "the indexer is broken"
 * meant querying the gateway by hand while the state still held.
 */
function gatewayErrorDetail(errors: { message?: string }[]): string {
  const message = errors.map((e) => e.message).find((m) => typeof m === "string" && m.length > 0);
  if (!message) return "gateway errors";
  const compact = message.replace(/\s+/g, " ").trim();
  return `gateway: ${compact.length > 160 ? `${compact.slice(0, 159)}…` : compact}`;
}

/**
 * One probe per configured subgraph. In reserve since task_189 — see {@link probeSubgraph}.
 *
 * The Graph key reaching the container is not a given: until task_056 the deploy job wrote a
 * variable name nothing read, so discovery ran for months on the gateway fallback alone. Probing
 * the key is therefore probing a real, previously-lived failure.
 *
 * **Not critical, since task_061.** Discovery falls back to the gateway's own index, so a dead
 * subgraph is a real degradation of the fee history and APR without being an outage — and calling it
 * critical is what made 10.8 % of a day's synthetic runs page about something no user could feel
 * (2026-08-11). What the subgraph outage costs is now stated by `failed` even while `status` stays
 * `ok`; what would be an outage is `discovery:<chain>` below. The earlier probe also only ever asked
 * Unichain, so a broken Base subgraph — the chain that discovery actually reads FROM — was invisible.
 */
/**
 * Запрос пробы. Спрашивает то же, чем живёт продукт, а не только метаданные.
 *
 * `_meta` — самый дешёвый и самый нерепрезентативный вопрос к сабграфу: он отвечает, пока жив хоть
 * какой-то индексер и хоть какой-то его снимок, и устроен так, чтобы отвечать даже про отставший
 * индекс. Запрос сущностей требует аттестации, и `no attestation: indexing_error` означает, что у
 * индексера сабграф в состоянии сбоя — при том что «докуда доиндексировал» он сообщить может.
 *
 * Разошлось это на проде и держалось 13.5 часов (task_070): проба зеленела с растущим номером блока,
 * а `fetchPool` в ту же секунду получала `bad indexers`. Зелёная проба означала «сабграф отвечает», а
 * читали её как «сабграфом можно пользоваться» — с task_061 `failed[]` стал единственным внешним
 * индикатором деградации сабграфа, и на него опираются отчёты контура и правило алертинга.
 *
 * `_meta` остаётся в том же запросе ради `detail`: форма «indexed to block N» не меняется, и всё, что
 * на неё смотрит, продолжает работать.
 */
const SUBGRAPH_PROBE_QUERY =
  "{ _meta { block { number timestamp } } pools(first: 1) { id poolDayData(first: 1) { feesUSD } } }";

/**
 * Asked alongside, because a gateway whose every indexer refuses attestation answers the entity
 * query only after trying each of them in turn: 15.6–15.8 s on Ethereum on 2026-10-10, against a 4 s
 * budget. For three days `subgraph:1` read `TimeoutError` — the same words as a slow indexer — and
 * held every `/api/health` for the full 4 s (Cloudflare origin p95 ≈ 4 040 ms), while `_meta` alone
 * said what was wrong in 0.15 s (hygiene п.38, task_167).
 */
const SUBGRAPH_META_QUERY = "{ _meta { hasIndexingErrors block { number } } }";
/**
 * How long the entity query still gets once `_meta` has said `hasIndexingErrors`. A subgraph can carry
 * non-fatal indexing errors and serve entities perfectly well; such an answer arrives in well under a
 * second, so this keeps that case green without making the broken case wait out the whole budget.
 */
const INDEXING_ERRORS_GRACE_MS = 1_000;

/**
 * How far behind the chain an index may be before the probe calls it red (seconds).
 *
 * An indexer that has stopped answers fast and without errors, and passes every check above: the
 * Base index stood at block 51511018 from 2026-09-19 09:49Z for over a day while `subgraph:8453`
 * stayed green and every shelf and pool page served that block as "24h" (task_121). The gateway
 * itself only declares `too far behind` much later — on Unichain that took more than a day. Healthy
 * indexes on all four chains sit 1–23 s behind head; 30 minutes is well clear of that and well
 * inside the hourly shelf TTL, so the index is called out before its staleness has propagated
 * through a whole cache cycle. One constant, so the owner can move it.
 */
export const SUBGRAPH_MAX_LAG_SECONDS = 1_800;

/** A Graph that refuses the key, or has none, is OFF — not a failure to wait out (2026-10-22). */
const RESERVE_OFF = /payment required|auth error|THEGRAPH_API_KEY not set|no subgraph/i;

/**
 * The `subgraph:<chain>` check as /api/health reports it since task_189: the subgraph is a reserve,
 * so the check is always green and says in `detail` whether the reserve is usable, off, or failing.
 * The verdict underneath is {@link probeSubgraphSource}, unchanged — the day the key is paid again,
 * `reserve: indexed to block N` comes back by itself.
 */
export async function probeSubgraph(chainId: number, opts: ProbeOptions = {}): Promise<HealthCheck> {
  const c = await probeSubgraphSource(chainId, opts);
  const detail = c.ok
    ? `reserve: ${c.detail ?? "ok"}`
    : `reserve, ${RESERVE_OFF.test(c.detail ?? "") ? "off" : "failing"}: ${c.detail ?? "failed"}`;
  return { ...c, ok: true, reserve: true, detail };
}

/** Whether the subgraph itself answers, judged as before task_189 — what `probeSubgraph` reports as reserve state. */
export async function probeSubgraphSource(chainId: number, opts: ProbeOptions = {}): Promise<HealthCheck> {
  const { fetchImpl = fetch, env = process.env, timeoutMs = DEFAULT_TIMEOUT_MS, now = Date.now } = opts;

  return timed(`subgraph:${chainId}`, false, now, async () => {
    if (!env.THEGRAPH_API_KEY) return { ok: false, detail: "THEGRAPH_API_KEY not set" };
    if (!V4_SUBGRAPH_IDS[chainId]) return { ok: false, detail: "no subgraph configured" };

    const url = v4SubgraphUrl(chainId, env.THEGRAPH_API_KEY);
    if (!url) return { ok: false, detail: "no subgraph url" };

    const post = (query: string, signal: AbortSignal) =>
      fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query }),
        signal,
      });
    // Both at once: the cheap question cannot slow the real one down, only cut it short.
    const meta = post(SUBGRAPH_META_QUERY, AbortSignal.timeout(timeoutMs))
      .then(async (r) => (r.ok ? ((await r.json()) as { data?: { _meta?: { hasIndexingErrors?: boolean; block?: { number?: number } } } }) : undefined))
      .catch(() => undefined);
    const cut = new AbortController();
    const entity = post(SUBGRAPH_PROBE_QUERY, AbortSignal.any([AbortSignal.timeout(timeoutMs), cut.signal]));
    entity.catch(() => {});

    const m = (await meta)?.data?._meta;
    if (m?.hasIndexingErrors === true) {
      const quick = await Promise.race([
        entity.then(
          (r) => r,
          () => undefined,
        ),
        new Promise<undefined>((r) => setTimeout(r, INDEXING_ERRORS_GRACE_MS)),
      ]);
      if (!quick) {
        cut.abort();
        return { ok: false, detail: `indexing errors, indexed to block ${m.block?.number ?? "?"}` };
      }
    }

    let res: Response;
    try {
      res = await entity;
    } catch (e) {
      // The probe's budget (4 s) is shorter than the gateway's `bad indexers` answer (9–11 s), so for
      // five days it said `TimeoutError` while the pool page, a second later, got the real reason.
      // The page's loader remembers that reason for a minute (task_116); when it has one, say it.
      const last = recentPoolFetchError(chainId, now());
      const name = errorName(e);
      // Only when the loader knows more than the probe does: a loader that also timed out adds nothing.
      if (!last || last === name) throw e;
      return { ok: false, detail: `${name}; last pool fetch: ${last.length > 120 ? `${last.slice(0, 119)}…` : last}` };
    }
    if (!res.ok) return { ok: false, detail: `gateway HTTP ${res.status}` };

    const body = (await res.json()) as {
      data?: { _meta?: { block?: { number?: number; timestamp?: number } }; pools?: unknown[] };
      errors?: { message?: string }[];
    };

    // `errors` решает первым и решает всегда, даже когда рядом лежит заполненная `data`. Именно этот
    // случай и держался 13.5 часов: гейтвей отдавал актуальный `_meta.block.number` и одновременно
    // `no attestation: indexing_error` на запрос сущностей.
    if (body.errors?.length) return { ok: false, detail: gatewayErrorDetail(body.errors) };

    const block = body.data?._meta?.block?.number;
    if (typeof block !== "number") return { ok: false, detail: "no _meta block" };

    // Возраст индекса, а не только его наличие: стоящий индексер отвечает быстро и без ошибок, и до
    // task_121 проходил все проверки выше (Base, сутки на одном блоке при зелёной пробе). Гейтвей
    // отдаёт `_meta.block.timestamp`; без него — как раньше, по одному номеру блока не судим.
    const timestamp = body.data?._meta?.block?.timestamp;
    if (typeof timestamp === "number" && timestamp > 0) {
      const lag = Math.max(0, Math.round(now() / 1000 - timestamp));
      if (lag > SUBGRAPH_MAX_LAG_SECONDS) {
        return { ok: false, detail: `indexed to block ${block}, ~${Math.round(lag / 60)} min behind head` };
      }
    }

    // Пустой массив `pools` пробу НЕ краснит: пустой сабграф — это состояние данных, а не отказ
    // источника. Красным делает только `errors` выше и отставание индекса.
    return { ok: true, detail: `indexed to block ${block}` };
  });
}

/**
 * The product outcome, and the only thing here that deserves to be critical: can this chain list
 * pools at all, from whichever source answers?
 *
 * It asks the app's own `/api/pools/<chainId>` rather than calling `discoverPools` directly, on
 * purpose — that is the exact URL the create flow fetches, so the check covers the route, its cache
 * and its stale-fallback too, not just the library underneath. The route caches discovery for an
 * hour, so this costs a serialization, not an upstream round trip; the endpoint's own 30 s cache
 * bounds the rest.
 *
 * `stale: true` still counts as ok: serving the last good snapshot is the fallback working, which is
 * the difference between "degraded" and "the create flow is empty" that task_061 exists to draw.
 */
export async function probeDiscovery(chainId: number, opts: ProbeOptions & { stableOnly?: boolean } = {}): Promise<HealthCheck> {
  const { fetchImpl = fetch, env = process.env, timeoutMs = DISCOVERY_TIMEOUT_MS, now = Date.now, stableOnly = true } = opts;

  // Two shelves, two cache entries, two probes (task_081). The Stable and Volatile lists are
  // separate unstable_cache keys that fail independently — the volatile snapshot was 24 hours old on
  // every chain while `discovery:<chain>` reported the stable one fresh. Same body, same threshold,
  // same criticality: an empty volatile shelf means "cannot create a Volatile manager" exactly as
  // the stable one does for Stable. The name says which half to fix.
  const name = stableOnly ? `discovery:${chainId}` : `discovery:${chainId}:volatile`;
  return timed(name, true, now, async () => {
    const res = await fetchImpl(`${selfOrigin(env)}/api/pools/${chainId}${stableOnly ? "" : "?stableOnly=false"}`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, detail: `pools HTTP ${res.status}` };

    const body = (await res.json()) as {
      pools?: unknown[];
      source?: string;
      stale?: boolean;
      updatedAt?: number;
      indexedAt?: number;
      carriedFrom?: number;
      dataAt?: number;
    };
    const count = Array.isArray(body.pools) ? body.pools.length : 0;
    if (count === 0) return { ok: false, detail: `no pools (source ${body.source ?? "?"})` };

    // Возраст ДАННЫХ шлюза, а не нашего снимка (task_218): «snapshot 15m old» двенадцать дней читался
    // как свежесть, пока ExploreStats по Arbitrum стоял на 10-20. Пробу не краснит — она критична и про
    // то, есть ли витрина, а витрина есть (APR скрыт, TVL на месте). Красная проба той же причины —
    // некритичная `prices:<chain>`: тот же снимок, тот же порог.
    const dataAt = typeof body.dataAt === "number" ? body.dataAt : undefined;
    const gwAge =
      dataAt === undefined
        ? ""
        : `, gateway data ${((now() - dataAt) / 3_600_000).toFixed(1)} h old${gatewayStale(dataAt, now()) ? ` (${new Date(dataAt).toISOString()}), APR withheld` : ""}`;

    // «snapshot 35m old» — возраст НАШЕГО снимка; когда индекс под ним стоит, эта фраза читается
    // как свежесть данных. Возраст самих данных — `indexedAt` (task_121): дописывается, когда он за
    // порогом пробы сабграфа, и пробу не краснит — витрина есть, менеджер создать можно.
    const indexLag = typeof body.indexedAt === "number" ? Math.round(now() / 1000 - body.indexedAt) : null;
    const behind = indexLag !== null && indexLag > SUBGRAPH_MAX_LAG_SECONDS ? `, index ${fmtLag(indexLag)} behind` : "";

    // Возраст снимка, а не его наличие. Пять суток подряд эта проба была зелёной, пока фоновая
    // ревалидация падала 561 раз в сутки и витрина отдавала запись четырёхчасовой давности при
    // часовом TTL (task_072). Никакой другой наблюдатель этого тоже не видел: `failed[]` пуст,
    // синтетика 863/863 OK.
    //
    // Заметить это по `body.stale` нельзя: `unstable_cache` отдаёт просроченную запись по УСПЕШНОЙ
    // ветке, а `stale: true` выставляется только когда исключение доходит до обработчика запроса.
    // При фоновом обновлении оно туда не доходит. Единственный признак, который переживает это
    // устройство, — время.
    const ageMin = typeof body.updatedAt === "number" ? Math.round((now() - body.updatedAt) / 60_000) : null;
    const age = ageMin === null ? "" : `, snapshot ${ageMin}m old`;
    // A carried shelf (task_164) is the subgraph's last answer standing in for a poorer gateway one: green,
    // but it says since when, so «8 pools via subgraph» does not read as «the subgraph answered just now».
    const carried = typeof body.carriedFrom === "number" ? `, carried ${Math.round((now() - body.carriedFrom) / 60_000)}m` : "";
    const source = `${count} pools via ${body.source ?? "?"}${body.stale ? " (stale)" : ""}${carried}`;

    // Порог — два TTL. Одного мало: ленивая ревалидация по устройству догоняет с опозданием, и запись
    // штатно живёт дольше своего TTL, пока за ней никто не пришёл. Два — первое приближение, уточнять
    // по факту первых ложных срабатываний, а не заранее.
    //
    // `critical` при этом остаётся true (проба про доступность продукта), но устаревший снимок сам по
    // себе продукт не ломает — пулы отдаются. Поэтому красным он делает пробу, а не весь отчёт: у
    // `aggregate` одна красная критичная проба из нескольких даёт `degraded`, а не `fail`.
    if (ageMin !== null && ageMin * 60_000 > 2 * POOLS_REVALIDATE_SECONDS * 1000) {
      return { ok: false, detail: `${source}${age}${behind}${gwAge} — stale beyond 2x TTL` };
    }
    return { ok: true, detail: `${source}${age}${behind}${gwAge}` };
  });
}

/** `47m` under an hour, `22h` from there — the granularity a lag is read at. */
function fmtLag(seconds: number): string {
  return seconds < 3600 ? `${Math.round(seconds / 60)}m` : `${Math.round(seconds / 3600)}h`;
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

/**
 * Whether the chain's token→USD map is populated. Non-critical: prices do not switch the service
 * off. But an empty map, cached for an hour, valued every volatile token on the chain at nothing
 * and nothing observed it (task_078) — the same "invisible to every watcher" shape as the stale
 * discovery snapshot above, so it gets the same treatment. Chains with a gateway only: a chain
 * without one answers `source: "none"` by design and must not train anyone to ignore this probe.
 */
export function pricesChainIds(): number[] {
  return discoveryChainIds().filter((id) => GATEWAY_CHAINS.has(id));
}

export async function probePrices(chainId: number, opts: ProbeOptions = {}): Promise<HealthCheck> {
  const { fetchImpl = fetch, env = process.env, timeoutMs = DISCOVERY_TIMEOUT_MS, now = Date.now } = opts;

  return timed(`prices:${chainId}`, false, now, async () => {
    const res = await fetchImpl(`${selfOrigin(env)}/api/prices/${chainId}`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, detail: `prices HTTP ${res.status}` };
    const body = (await res.json()) as { prices?: Record<string, number>; source?: string; stale?: boolean; dataAt?: number };
    const count = body.prices ? Object.keys(body.prices).length : 0;
    if (count === 0) return { ok: false, detail: `no prices (source ${body.source ?? "?"})` };
    // The gateway's own clock (task_198): a frozen upstream answers 200 with every token priced.
    const dataAt = typeof body.dataAt === "number" ? body.dataAt : undefined;
    const age = dataAt !== undefined ? `; gateway data ${((now() - dataAt) / 3_600_000).toFixed(1)} h old (${new Date(dataAt).toISOString()})` : "";
    if (gatewayStale(dataAt, now())) return { ok: false, detail: `${count} tokens priced${age}, over ${GATEWAY_STALE_MS / 3_600_000} h` };
    return { ok: true, detail: `${count} tokens priced${body.stale ? " (stale)" : ""}${age}` };
  });
}

/**
 * The Think Tank strategy feed (task_223). Never critical: without it the landing loses one row and
 * /strategies shows a placeholder — nothing a user came for stops working. Red (one 🟡 a day from the
 * synthetic checker) when the feed is unreadable or over 24 h old, i.e. when the shelf is hidden.
 *
 * HTTP 404 is red like any other failure: the factory publishes `shelf.json` since 2026-11-04, so a
 * missing one means it has broken, not that it is late.
 */
export async function probeThinkTankShelf(opts: ProbeOptions = {}): Promise<HealthCheck> {
  const { fetchImpl = fetch, env = process.env, timeoutMs = DEFAULT_TIMEOUT_MS, now = Date.now } = opts;
  return timed("think-tank:shelf", false, now, async () => {
    const got = await fetchShelf({ fetchImpl, env, timeoutMs });
    if (!got.ok) return { ok: false, detail: `${got.error}; strategies hidden` };
    const t = now();
    const age = `data ${((t - got.shelf.generatedAt) / 3_600_000).toFixed(1)} h old (${new Date(got.shelf.generatedAt).toISOString()})`;
    const fresh = shelfFreshness(got.shelf.generatedAt, t);
    const count = `${got.shelf.strategies.length} strategies`;
    if (fresh === "hidden") return { ok: false, detail: `${count}, ${age}, over 24 h: strategies hidden` };
    return { ok: true, detail: `${count}, ${age}${fresh === "stale" ? ", stale" : ""}` };
  });
}

export async function healthReport(opts: ProbeOptions = {}): Promise<HealthReport> {
  const { now = Date.now, env = process.env, log = defaultLog } = opts;
  const started = now();
  const checks = await Promise.all([
    ...probedChainIds().map((id) => probeChain(id, opts)),
    ...subgraphChainIds().map((id) => probeSubgraph(id, opts)),
    ...discoveryChainIds().flatMap((id) => [probeDiscovery(id, opts), probeDiscovery(id, { ...opts, stableOnly: false })]),
    ...pricesChainIds().map((id) => probePrices(id, opts)),
    probeThinkTankShelf(opts),
  ]);

  const version = buildVersion(env);
  const failed = checks.filter((c) => !c.ok);
  for (const c of failed) {
    log(
      JSON.stringify({
        evt: "health.probe.failed",
        // Epoch ms, the same field the client-error sink writes (task_058), so both durable files
        // read with one `awk -F'"t":'`. Without it the only time axis was `version`, i.e. "some
        // time during that deploy" (task_077).
        t: now(),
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

/**
 * Совпадает ли предъявленный ключ с ожидаемым. Вынесено сюда, а не оставлено в роуте, по той же
 * причине, что и всё остальное в этом файле: гейт покрытия смотрит на `src/lib`, и логика, которую
 * нельзя доказать тестом, рано или поздно оказывается неверной.
 *
 * Пустой ожидаемый ключ означает «обхода не существует» — это не «пускать всех».
 *
 * Сравнение за постоянное время избыточно для health-эндпойнта, и всё же сделано так: дешевле, чем
 * потом объяснять на ревью, почему единственное сравнение секрета в кодовой базе — небрежное.
 */
export function checkerKeyMatches(given: string | null, expected: string | undefined): boolean {
  if (!expected || !given) return false;
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
