import type { Address, Hex } from "viem";
import type { OraclePosition } from "@/lib/data/positionHistoryOracle";
import type { HistoryClient } from "@/lib/data/positionHistory";
import type { LogClient } from "@/lib/data/logScan";
import { resolve } from "../sources/cascade.js";
import { graphHistorySource, type HistoryQuery, type Queryer } from "../sources/graphHistory.js";
import { oracleHistorySource } from "../sources/oracleHistory.js";
import { chainHistorySource } from "../sources/chainHistory.js";
import { withEntryFrom } from "../sources/entryFill.js";
import {
  chainOperatorsSource,
  graphOperatorsSource,
  lensOperatorsSource,
  type OperatorList,
  type OperatorQuery,
} from "../sources/operators.js";
import type { Answer } from "../sources/types.js";
import { deploymentAddresses } from "@/lib/contracts";
import { fromBlockFor, maxLagBlocks, type Config } from "../config.js";

/**
 * The reads this service offers, each assembled from its own cascade.
 *
 * Assembling per read rather than once globally is deliberate: the sources available for "who are the
 * operators" are not the sources available for "what happened to this position", and pretending they
 * are is how a source ends up being asked a question it cannot answer and reported as broken for it.
 */
export type Reads = {
  positionHistory(q: HistoryQuery): Promise<Answer<OraclePosition[]>>;
  operators(q: OperatorQuery): Promise<Answer<OperatorList>>;
};

export function makeReads(opts: {
  config: Config;
  /** Absent when no database is configured — then the index is simply not in the cascade. */
  db?: Queryer;
  clients: Map<number, HistoryClient & LogClient>;
}): Reads {
  const { config, db, clients } = opts;
  const schemaFor = (chainId: number) => (db ? config.schemas[chainId] : undefined);
  const clientFor = (chainId: number) => clients.get(chainId);
  const lensFor = (chainId: number) => deploymentAddresses(chainId).lens;

  // A `db` that is absent leaves the graph source out entirely rather than present-and-failing: a
  // deployment without a database is a deployment that reads from the oracle, not a degraded one, and
  // the degradation trail should not fill up with the same expected miss on every single request.
  // Chain head, cached for a few seconds: every request would otherwise cost an extra RPC round trip
  // just to learn a number that moves once a block.
  const headCache = new Map<number, { at: number; head: bigint }>();
  const headFor = async (chainId: number) => {
    const hit = headCache.get(chainId);
    if (hit && Date.now() - hit.at < 5_000) return hit.head;
    const client = clients.get(chainId) as { getBlockNumber?: () => Promise<bigint> } | undefined;
    if (!client?.getBlockNumber) return undefined;
    const head = await client.getBlockNumber();
    headCache.set(chainId, { at: Date.now(), head });
    return head;
  };

  // Asked only when the index has never seen the manager, so it costs one call per miss, not per read.
  const hasCode = async (chainId: number, address: string) => {
    const client = clients.get(chainId) as { getCode?: (a: { address: `0x${string}` }) => Promise<string | undefined> } | undefined;
    if (!client?.getCode) return undefined;
    const code = await client.getCode({ address: address as `0x${string}` });
    return !!code && code !== "0x";
  };

  const oracleHistory = oracleHistorySource({ enabled: config.oracle.enabled, baseUrl: config.oracle.baseUrl });
  const graphHistory = db
    ? graphHistorySource({
        enabled: true,
        schemaFor,
        db,
        maxLagBlocksFor: (chainId) => maxLagBlocks(chainId, config.maxIndexLagSeconds),
        headFor,
        hasCode,
      })
    : undefined;

  const historySources = [
    // The index has no entry basket; the oracle does, for the same salts (task_165).
    ...(graphHistory ? [config.oracle.enabled ? withEntryFrom(graphHistory, async (q) => (await oracleHistory.fetch(q)).data) : graphHistory] : []),
    oracleHistory,
    chainHistorySource({ enabled: config.chainScan, clientFor, fromBlockFor }),
  ];

  const operatorSources = [
    // The contract first, unlike every other read here: "who may act right now" is current state, and
    // one lens call answers it without being able to lag. The index follows for the managers whose
    // code cannot enumerate.
    lensOperatorsSource({ enabled: true, clientFor: clientFor as never, lensFor }),
    ...(db ? [graphOperatorsSource({ enabled: true, schemaFor, db })] : []),
    // No oracle step: the Envelop history API deliberately exposes only position-scoped kinds
    // (fees, reinvest, recenter). Operators are a manager-wide fact and it has no route for them yet,
    // so there is nothing between the index and a log scan.
    chainOperatorsSource({ enabled: config.chainScan, clientFor, fromBlockFor }),
  ];

  return {
    positionHistory: (q) => resolve(historySources, q),
    operators: (q) => resolve(operatorSources, q),
  };
}

/** Base units stay strings all the way out; JSON.parse would round them above 2^53. */
export function historyToJson(a: Answer<OraclePosition[]>) {
  return {
    source: a.source,
    indexed_to_block: a.indexedToBlock ?? null,
    degraded: a.degraded,
    positions: a.data,
  };
}

export function operatorsToJson(a: Answer<OperatorList>) {
  return {
    source: a.source,
    indexed_to_block: a.indexedToBlock ?? null,
    degraded: a.degraded,
    operators: a.data.operators,
    /** True only on the scan path, and it means the list may still contain a revoked operator. */
    partial: a.data.partial,
  };
}

export type { HistoryQuery, OperatorQuery, Hex, Address };
