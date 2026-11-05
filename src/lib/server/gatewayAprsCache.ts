import { fetchGatewayPoolAprs, type GatewayPoolFacts } from "@/lib/data/exploreGateway";
import type { CacheWrapper } from "@/lib/data/poolCache";
import { logHealthLine } from "@/lib/server/healthLog";
import { POOLS_REVALIDATE_SECONDS } from "@config/discovery";

/**
 * The per-chain APR map behind the pool page and /api/pool (`gateway-aprs,<chain>`), through the
 * caller's `unstable_cache`. One gateway request serves every pool on the chain, so it is cached per
 * chain, on the same TTL as /api/pools: the create wizard and the position card must not print two
 * different "% APR" for the same pool at the same moment (task_031).
 *
 * A failure is logged before it is rethrown (task_224), for the reason `cachedDiscover` spells out:
 * as unstable_cache's BACKGROUND revalidation the throw never reaches a handler — Next swallows it and
 * prints a stack trace to a stdout that dies with the container. The rethrow stays: a throw is not
 * cached, and an empty map would be.
 */
export function cachedGatewayAprsLoader(
  cache: CacheWrapper,
  opts: { log?: (line: string) => void; fetchImpl?: (chainId: number) => Promise<Record<string, GatewayPoolFacts>> } = {},
): (chainId: number) => Promise<Record<string, GatewayPoolFacts>> {
  const log = opts.log ?? logHealthLine;
  const load = opts.fetchImpl ?? ((c: number) => fetchGatewayPoolAprs(c));
  return (chainId) =>
    cache(
      async () => {
        try {
          return await load(chainId);
        } catch (e) {
          log(
            JSON.stringify({
              evt: "cache.revalidate.failed",
              t: Date.now(),
              key: `gateway-aprs,${chainId}`,
              reason: e instanceof Error ? e.message : "gateway aprs failed",
              version: process.env.APP_COMMIT || "dev",
            }),
          );
          throw e;
        }
      },
      ["gateway-aprs", String(chainId)],
      { revalidate: POOLS_REVALIDATE_SECONDS, tags: [`gateway-aprs-${chainId}`] },
    )();
}
