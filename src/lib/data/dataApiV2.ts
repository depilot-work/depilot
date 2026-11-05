import { DATA_API_BASE } from "@config/discovery";

// Uniswap data.v2 DataApiService (task_222) — what replaced the retired explore.v1 ExploreStats on
// 2026-11-02 (`410 {"code":"GONE","message":"uniswap.explore.v1 is retired. Use data.v2.DataApiService."}`).
//
// Not in Uniswap's developer docs: the shape below comes from the open interface code
// (Uniswap/interface, `apps/web/functions/utils/dataApiService.ts` — "keyless", JSON codec over
// Connect) and a live check. Plain Connect-over-HTTP: POST, JSON body = the request message, no key,
// no browser headers. `@uniswap/client-data-api` carries no licence, so these are our own minimal types.
//
// Facts from the live check that the types alone do not tell:
// * enums go over the wire by their full names — a short "V4" is silently ignored and V3 pools come back;
// * `stats.apr` is a PERCENT (18.3 = 18.3 %), the fee APR net of the protocol fee; rewards are separate;
// * ListPools carries no token prices — those come from GetTokens (`price.spotUsd`);
// * no answer carries a data clock: the time of a successful answer is the only "as of" there is.

export const V4 = "PROTOCOL_VERSION_V4";
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
/** ListPools' page cap. */
export const DATA_API_PAGE_SIZE = 100;
/** Per-request budget: a hung upstream must not hold a page or a cache refresh. */
export const DATA_API_TIMEOUT_MS = 10_000;
/** GetTokens batch; 100 answered in one call in the live check. */
const TOKENS_BATCH = 100;

export type DaToken = {
  chainId?: number;
  address?: string;
  symbol?: string;
  decimals?: number;
  name?: string;
  price?: { spotUsd?: number } | null;
};

export type DaPool = {
  chainId?: number;
  poolId: string;
  token0?: DaToken;
  token1?: DaToken;
  protocolVersion?: string;
  tickSpacing?: number;
  /** The PoolKey fee, hundredths of a bip. */
  feeTier?: number;
  /** What a swap pays now — differs from feeTier on dynamic-fee pools. */
  effectiveFee?: number;
  isDynamicFee?: boolean;
  hookAddress?: string;
};

export type DaStats = {
  tvl?: number;
  volume1d?: number;
  volume30d?: number;
  /** Fee APR in PERCENT. */
  apr?: number;
  rewardApr?: number;
  totalApr?: number;
};

export type RankedPool = { pool: DaPool; stats?: DaStats };

/** The service answered with an HTTP error. `status` lets callers tell 410 (retired) from 5xx. */
export class DataApiError extends Error {
  constructor(
    readonly method: string,
    readonly status: number,
  ) {
    super(`uniswap data api ${status}`);
  }
}

/**
 * Pauses before the 2nd and 3rd attempt (task_224). data.v2 answers a short 503 about once an hour, and
 * one such answer used to fail a whole hourly revalidation. Only 5xx and 429 are retried: any other 4xx
 * (410 above all — "retired", task_222) is final and leaves at once. A timeout is not retried either,
 * so a hung upstream costs one {@link DATA_API_TIMEOUT_MS}, not three.
 */
export const DATA_API_RETRY_DELAYS_MS: readonly number[] = [250, 750];
const retryable = (status: number) => status >= 500 || status === 429;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function dataApiPost<T>(method: string, body: object, timeoutMs = DATA_API_TIMEOUT_MS): Promise<T> {
  const payload = JSON.stringify(body);
  let failed: DataApiError | undefined;
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    let status: number;
    try {
      res = await fetch(`${DATA_API_BASE}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json", "connect-protocol-version": "1" },
        body: payload,
        signal: AbortSignal.timeout(timeoutMs),
      });
      status = res.status;
    } catch (e) {
      // A retry that did not get an HTTP answer at all (timeout, reset) ends the attempts; the service's
      // own last answer is the better account of what went wrong.
      throw failed ?? e;
    }
    if (res.ok) return (await res.json()) as T;
    failed = new DataApiError(method, status);
    const delay = DATA_API_RETRY_DELAYS_MS[attempt];
    if (!retryable(status) || delay === undefined) throw failed;
    // A little jitter, so the chains' revalidations that failed together do not come back together.
    await sleep(delay + Math.floor(Math.random() * 100));
  }
}

type ListPoolsResponse = { pools?: RankedPool[]; page?: { nextPageToken?: string } };

/**
 * V4 pools of one chain, TVL-ordered, up to `pages` pages of {@link DATA_API_PAGE_SIZE}. `hookless`
 * asks the service for hooks = address(0) only; `searchQuery` narrows to a poolId (an exact id comes
 * back as its one pool). Throws on the first failed page: half a list would silently drop pools.
 */
export async function listV4Pools(
  chainId: number,
  opts: { hookless?: boolean; pages?: number; pageSize?: number; searchQuery?: string } = {},
): Promise<RankedPool[]> {
  const pages = Math.max(1, opts.pages ?? 1);
  const out: RankedPool[] = [];
  let pageToken: string | undefined;
  for (let i = 0; i < pages; i++) {
    const r = await dataApiPost<ListPoolsResponse>("ListPools", {
      chainIds: [chainId],
      sort: { orderBy: "POOLS_ORDER_BY_TVL" },
      filter: {
        protocolVersions: [V4],
        ...(opts.hookless ? { hooks: ZERO_ADDRESS } : {}),
        ...(opts.searchQuery ? { searchQuery: opts.searchQuery, includeSpam: true } : {}),
      },
      page: { pageSize: opts.pageSize ?? DATA_API_PAGE_SIZE, ...(pageToken ? { pageToken } : {}) },
    });
    // The filter is ours to trust only once checked: a misspelt enum is ignored, not refused.
    for (const p of r.pools ?? []) if (p?.pool?.protocolVersion === V4 && typeof p.pool.poolId === "string") out.push(p);
    pageToken = r.page?.nextPageToken || undefined;
    if (!pageToken) break;
  }
  return out;
}

type GetTokensResponse = { tokens?: DaToken[] };

/** USD spot prices by lowercase address, for the given tokens of one chain. Unpriced tokens are absent. */
export async function getTokenPrices(chainId: number, addresses: readonly string[]): Promise<Record<string, number>> {
  const unique = [...new Set(addresses.map((a) => a.toLowerCase()).filter(Boolean))];
  const out: Record<string, number> = {};
  for (let i = 0; i < unique.length; i += TOKENS_BATCH) {
    const batch = unique.slice(i, i + TOKENS_BATCH);
    const r = await dataApiPost<GetTokensResponse>("GetTokens", { tokens: batch.map((address) => ({ chainId, address })) });
    for (const t of r.tokens ?? []) {
      const a = (t?.address || "").toLowerCase();
      const v = t?.price?.spotUsd;
      if (a && typeof v === "number" && Number.isFinite(v) && v > 0) out[a] = v;
    }
  }
  return out;
}

export const finite = (x: unknown): number | undefined => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
