import type { DiscoveryProbe } from "@/lib/data/discover";
import { Notice } from "@/components/ui/Notice";
import { CHAIN_BY_ID } from "@config/chains";

// What each upstream is, in words a user can act on. "We found nothing" invites the reader to assume
// the app is broken; naming the places we looked lets them tell the difference between "this chain
// has no such pools yet" and "something on our side is failing".
const PROBE_LABEL: Record<DiscoveryProbe, string> = {
  subgraph: "the backup Uniswap v4 index (The Graph)",
  explore: "Uniswap's Explore listing",
  topV4: "Uniswap's v4 pool list",
  onchain: "the known pools on this network, read on-chain",
};

function joinWords(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * Empty-state for pool discovery: says where we looked and what we were looking for.
 *
 * Base is the case that prompted this — both of its upstreams currently come back empty (Explore
 * reports no v4 pools for it at all, and the v4-native list answers null), so the old bare "No pools
 * found" read like a bug in the app rather than an absence upstream.
 */
export function NoPoolsFound({
  chainId,
  tried,
  stableOnly,
}: {
  chainId: number;
  tried: readonly DiscoveryProbe[];
  stableOnly: boolean;
}) {
  const chain = CHAIN_BY_ID[chainId]?.name ?? "this network";
  const what = stableOnly ? "hookless stablecoin pools" : "hookless Uniswap v4 pools";
  const where = joinWords(tried.map((t) => PROBE_LABEL[t]).filter(Boolean));

  return (
    <Notice>
      {where
        ? `We checked ${where} for ${what} on ${chain} and found none.`
        : `We found no ${what} on ${chain}.`}{" "}
      That usually means none are listed there yet, not that anything is wrong — if you know a pool,
      add it on the <b>Manual</b>{" "}
      tab by its tokens &amp; fee.
    </Notice>
  );
}
