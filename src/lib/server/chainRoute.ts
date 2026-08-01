import { NextResponse } from "next/server";

// The skeleton every /api/<thing>/[chainId] handler repeats: await the params promise, validate the
// chain id, run the cached fetch, and turn a failure into a 502 carrying an empty payload of the
// right shape (so the client can render "no data" rather than crash on a missing key).
//
// Deliberately NOT shared: the `revalidate` export and the unstable_cache key/TTL. Next requires the
// route-segment literal to be statically analysable in the route file itself, and each route's cache
// key and tag are what make its revalidation independent.

/** Reject anything that is not a positive integer chain id, the way every route already did. */
export function parseChainId(raw: string): number | undefined {
  const chainId = Number(raw);
  return Number.isInteger(chainId) && chainId > 0 ? chainId : undefined;
}

export type ChainRouteOptions<T> = {
  /** Runs only for a valid chain id. Throwing produces the 502 below. */
  load: (chainId: number) => Promise<T>;
  /** `cache-control` for the success response. */
  cacheControl: string;
  /** Shape merged into the 502 body so the client's destructuring still works. */
  emptyPayload: Record<string, unknown>;
  /** Fallback message when the thrown value is not an Error. */
  errorMessage: string;
};

/** Handle one GET /api/<thing>/[chainId] request. */
export async function handleChainRoute<T>(
  params: Promise<{ chainId: string }>,
  opts: ChainRouteOptions<T>,
): Promise<NextResponse> {
  const { chainId: raw } = await params;
  const chainId = parseChainId(raw);
  if (chainId === undefined) {
    return NextResponse.json({ error: `bad chainId ${raw}` }, { status: 400 });
  }
  try {
    const data = await opts.load(chainId);
    return NextResponse.json({ chainId, ...data }, { headers: { "cache-control": opts.cacheControl } });
  } catch (e) {
    const message = e instanceof Error ? e.message : opts.errorMessage;
    return NextResponse.json({ chainId, ...opts.emptyPayload, error: message }, { status: 502 });
  }
}
