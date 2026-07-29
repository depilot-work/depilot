import { NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { isAddress, type Address } from "viem";
import { fetchUserWnfts, indexedChains, toDiscoveredManagers } from "@/lib/data/envelopOracle";

// Manager discovery through the Envelop wNFT oracle. The browser GETs
// /api/managers/<chainId>?owner=0x…; one request replaces scanning the factory's whole log history
// (279 `eth_getLogs` calls on Arbitrum today, growing ~35/day — see lib/data/managers.ts).
//
// Proxied rather than called from the browser even though the upstream sets `access-control-allow-
// origin: *`: it still answers 403 without a key today, so keeping it server-side means opening it
// up (or adding a key) is an env change, not a client release. It is also the one place the
// undocumented response shape is normalised.
//
// The contract with the client is deliberately three-valued. `unsupported` means "this route cannot
// answer — go scan the logs", and is returned for an unindexed chain AND for any upstream failure.
// It must never be confused with an empty list, which is a real answer meaning "this wallet owns no
// managers". Conflating the two would show "no managers yet" to someone who has them.

export const runtime = "nodejs";

const COVERAGE_TTL_SECONDS = 3600;

// Which chains the oracle indexes moves as Envelop switches chains on, so it is read rather than
// hard-coded — a newly indexed chain starts using this path with no deploy. Cached for an hour;
// a failure here is not cached, so a blip does not pin every chain to the fallback.
const cachedCoverage = unstable_cache(async () => [...(await indexedChains())], ["envelop-oracle-chains"], {
  revalidate: COVERAGE_TTL_SECONDS,
  tags: ["envelop-oracle-chains"],
});

export async function GET(req: Request, props: { params: Promise<{ chainId: string }> }) {
  const params = await props.params;
  const chainId = Number(params.chainId);
  if (!Number.isInteger(chainId) || chainId <= 0) {
    return NextResponse.json({ error: `bad chainId ${params.chainId}` }, { status: 400 });
  }
  const owner = new URL(req.url).searchParams.get("owner");
  if (!owner || !isAddress(owner)) {
    return NextResponse.json({ error: "missing or invalid ?owner" }, { status: 400 });
  }

  // `unsupported` is a normal outcome, not an error: the caller has a working fallback. Answer 200
  // so it does not surface as a failed request in the console on every Unichain page load.
  const unsupported = (reason: string) =>
    NextResponse.json(
      { chainId, source: "unsupported" as const, reason, managers: [] },
      { headers: { "cache-control": "no-store" } },
    );

  try {
    const covered = await cachedCoverage();
    if (!covered.includes(chainId)) return unsupported("chain not indexed by the oracle");

    const managers = toDiscoveredManagers(await fetchUserWnfts(chainId, owner as Address));
    return NextResponse.json(
      // bigint is not JSON-serialisable; the client only needs the address, so send blockNumber as a
      // string and let it stay a string.
      {
        chainId,
        source: "oracle" as const,
        managers: managers.map((m) => ({ ...m, blockNumber: m.blockNumber?.toString() })),
        updatedAt: Date.now(),
      },
      // Per-wallet data: brief client-side reuse only, and never a shared/CDN cache.
      { headers: { "cache-control": "private, max-age=30" } },
    );
  } catch (e) {
    return unsupported(e instanceof Error ? e.message : "oracle request failed");
  }
}
