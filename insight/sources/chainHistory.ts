import type { OraclePosition } from "@/lib/data/positionHistoryOracle";
import { fetchPositionHistory, MAX_CHUNKED_SCAN_BLOCKS, type HistoryClient } from "@/lib/data/positionHistory";
import { SourceUnavailable, type Source } from "./types.js";
import type { HistoryQuery } from "./graphHistory.js";

/**
 * The last resort: read the logs directly.
 *
 * It is last for two reasons, and both are worth being explicit about rather than letting the ordering
 * imply them. It is expensive — a full scan over a position's lifetime, dozens of RPC calls, which is
 * exactly what the index exists to stop paying. And it can be **wrong in the dangerous direction**: a
 * throttled provider drops a span, the scan carries on rather than aborting, and the result silently
 * omits history. The scan reports that as `truncated`, and this source refuses to answer when it is
 * set — a partial history that looks complete is worse than no answer, because the caller above has no
 * way to tell.
 *
 * It also answers about **one salt at a time**. There is no cheap way to enumerate a manager's salts
 * from logs — for the volatile product nothing on chain links a salt to its pool — so a whole-manager
 * question is one this source genuinely cannot take.
 */
export function chainHistorySource(opts: {
  enabled: boolean;
  clientFor: (chainId: number) => HistoryClient | undefined;
  /** Factory deployment block per chain: no position predates it, so the scan can start there. */
  fromBlockFor: (chainId: number) => bigint;
  /** Override for tests; the default is what a chunked scan can cover. */
  maxSpanBlocks?: bigint;
}): Source<HistoryQuery, OraclePosition[]> {
  return {
    name: "chain",
    enabled: opts.enabled,

    async fetch(q) {
      if (!q.salt) {
        throw new SourceUnavailable("a log scan cannot enumerate a manager's positions, only read one", true);
      }
      const client = opts.clientFor(q.chainId);
      if (!client) {
        throw new SourceUnavailable(`no RPC configured for chain ${q.chainId}`, true);
      }

      // Decline up front when the span from the factory cannot fit a chunked scan. It always comes back
      // `truncated` then: on 2026-10-11 every salt checked on 130, 8453 and 42161 did (67 of 67), each
      // after up to 200 getLogs calls — the factory sits 2.8 M blocks back on Unichain and 27 M on
      // Arbitrum, against a 2 M cap. Deterministic: asking again will not make the span shorter.
      const from = opts.fromBlockFor(q.chainId);
      const head = await client.getBlockNumber();
      const span = head - from;
      if (span > (opts.maxSpanBlocks ?? MAX_CHUNKED_SCAN_BLOCKS)) {
        throw new SourceUnavailable(
          `a log scan from the factory spans ${span} blocks on chain ${q.chainId}, more than it can cover`,
          true,
        );
      }

      const h = await fetchPositionHistory(client, q.manager, q.salt, 0n, from);
      if (h.truncated) {
        throw new SourceUnavailable("the log scan was throttled and part of the range was skipped", false);
      }

      const position: OraclePosition = {
        chainId: q.chainId,
        manager: q.manager,
        salt: q.salt,
        poolId: h.poolId,
        openedAt: h.openedAt,
        lifetimeFees0: h.lifetimeFees0.toString(),
        lifetimeFees1: h.lifetimeFees1.toString(),
        events: h.events.map((e) => ({
          kind: e.kind,
          time: e.time,
          ...(e.fees0 !== undefined ? { fees0: e.fees0.toString() } : {}),
          ...(e.fees1 !== undefined ? { fees1: e.fees1.toString() } : {}),
          ...(e.tickLower !== undefined ? { tickLower: e.tickLower } : {}),
          ...(e.tickUpper !== undefined ? { tickUpper: e.tickUpper } : {}),
          ...(e.direction !== undefined ? { direction: e.direction } : {}),
          ...(e.counterpartSalt !== undefined ? { counterpartSalt: e.counterpartSalt } : {}),
          ...(e.kind === "move" && e.liquidity !== undefined ? { liquidity: e.liquidity.toString() } : {}),
        })),
      };
      if (h.entry) {
        position.entryAmount0 = h.entry.amount0.toString();
        position.entryAmount1 = h.entry.amount1.toString();
      }
      return { data: [position] };
    },
  };
}
