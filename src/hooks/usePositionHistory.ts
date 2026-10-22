"use client";

import { useQuery } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import type { Address, Hex } from "viem";
import { fetchPositionHistory, type HistoryClient, type PositionHistory } from "@/lib/data/positionHistory";
import { fetchManagerHistoryFromApi, saltKey, type ManagerHistory } from "@/lib/data/positionHistoryApi";
import { factoryFromBlock } from "@/lib/contracts";
import { splitLives } from "@/lib/data/historyLives";
import type { SupportedChainId } from "@config/chains";

// On-demand position history: disabled by default (no request until the user clicks). `load()` asks
// the oracle first and falls back to the on-chain scan only when the index cannot answer.
//
// Two queries, one manual trigger:
//
//   ["managerHistory", chainId, manager]        the indexed path — ONE request per manager, so a
//                                               card with five positions costs one, not five.
//                                               React Query dedupes the shared key across cards.
//   ["positionHistory", chainId, manager, salt] the fallback scan, per position and expensive
//                                               (183 RPC calls, see lib/data/positionHistory.ts).
//
// The discriminator is whether the index returned an entry for THIS salt:
//
//   * an entry, even one whose `events` is empty → a real answer; render it, run no scan. A position
//     that exists has at least its `open` marker, so an empty timeline under a present salt means
//     "nothing has happened yet", not "the index is behind".
//   * `source: "unsupported"`, or the salt missing from an otherwise fine response → the index cannot
//     answer for this position (chain not indexed, manager unknown, or the grabber has not caught up
//     with a just-opened position), so scan.
//
// Collapsing those two is the trap task_047 spends a section on: treat "cannot answer" as "no
// activity" and a position with a year of history renders blank; treat "no activity" as "cannot
// answer" and every freshly-opened position triggers the burst this replaces.
export function usePositionHistory(manager: Address | undefined, chainId: number | undefined, salt: Hex | undefined, openedAt: bigint) {
  const cid = chainId as SupportedChainId | undefined;
  const client = usePublicClient({ chainId: cid });

  const oracle = useQuery<ManagerHistory>({
    queryKey: ["managerHistory", chainId, manager],
    enabled: false, // manual — only runs on load()
    // Longer than the scan's: the route caches for a minute anyway, and every card on the screen
    // shares this entry.
    staleTime: 60_000,
    queryFn: () => fetchManagerHistoryFromApi(chainId!, manager!),
  });

  const scan = useQuery<PositionHistory>({
    queryKey: ["positionHistory", chainId, manager, salt],
    enabled: false, // manual — only runs when the oracle cannot answer
    staleTime: 5 * 60_000,
    queryFn: () =>
      fetchPositionHistory(
        client as unknown as HistoryClient,
        manager!,
        salt!,
        openedAt,
        chainId !== undefined ? (factoryFromBlock(chainId) ?? 0n) : 0n,
      ),
  });

  // The index keeps one record per salt across every time it was opened; the card is about the
  // position open now, so it gets only the part since `openedAt` (task_184, lib/data/historyLives.ts).
  // The scan needs no such cut: it reads from `openedAt` on to begin with.
  const record = salt === undefined ? undefined : indexedFor(oracle.data, salt);
  const indexed = record ? splitLives(record, Number(openedAt)).current : undefined;

  return {
    data: indexed ?? scan.data,
    /**
     * Which path answered — `undefined` until one has. `graph` is the Substreams index, `oracle` the
     * Envelop history API, `chain` lp-insight's own log scan, `browser` this tab's scan. They are not
     * interchangeable: the first knows the whole history, the last knows what it could reach — and
     * the last is the only one whose reach is bounded by this tab, so it carries its own tag (task_107).
     */
    source: indexed ? (indexedSource(oracle.data) ?? ("oracle" as const)) : scan.data ? ("browser" as const) : undefined,
    /** Head of the index that answered, when one did. */
    indexedToBlock: indexed ? oracle.data?.indexedToBlock : undefined,
    /** True while the oracle answered from a snapshot taken during an upstream outage. */
    stale: indexed !== undefined && oracle.data?.stale === true,
    loading: oracle.isFetching || scan.isFetching,
    // Only the scan's failure is the user's problem. An oracle that cannot answer is a normal state
    // with a working fallback, so it never surfaces as an error on the card.
    // `?? undefined` because React Query reports "no error" as null, and the declared type said
    // undefined — harmless where the card tests truthiness, a trap for anything checking === null.
    error: (scan.error as Error | null) ?? undefined,
    loaded: indexed !== undefined || scan.isSuccess,
    load: async () => {
      if (!manager || !salt || chainId === undefined) return;
      const { data } = await oracle.refetch();
      if (indexedFor(data, salt)) return;
      if (client) scan.refetch();
    },
  };
}

function indexedFor(history: ManagerHistory | undefined, salt: Hex): PositionHistory | undefined {
  if (!history || history.source === "unsupported") return undefined;
  return history.positions[saltKey(salt)];
}

function indexedSource(history: ManagerHistory | undefined) {
  return history && history.source !== "unsupported" ? history.source : undefined;
}
