import {
  OracleHistoryUnavailable,
  fetchManagerHistory,
  type OraclePosition,
} from "@/lib/data/positionHistoryOracle";
import { SourceUnavailable, type Source } from "./types.js";
import type { HistoryQuery } from "./graphHistory.js";

/**
 * The Envelop history API — the service that has been answering this question in production, and the
 * reason it is safe to put a fresh index in front of it.
 *
 * It already draws the line this cascade is built on: `OracleHistoryUnavailable.deterministic`
 * separates "asked and told no" from "could not ask". That maps onto {@link SourceUnavailable} exactly,
 * so nothing is reinterpreted here — an empty array from it is still an answer and still stops the
 * cascade.
 */
export function oracleHistorySource(opts: { enabled: boolean; baseUrl?: string }): Source<HistoryQuery, OraclePosition[]> {
  return {
    name: "oracle",
    enabled: opts.enabled,

    async fetch(q) {
      // `fetchManagerHistory` reads its base from ENVELOP_API_URL at call time — a wart inherited from
      // the web module it shares. Set it once at startup rather than swapping it around each call, which
      // is what the MCP server had to do and what made that path hard to reason about under concurrency.
      if (opts.baseUrl) process.env.ENVELOP_API_URL = opts.baseUrl;
      try {
        return { data: await fetchManagerHistory(q.chainId, q.manager, q.salt) };
      } catch (err) {
        if (err instanceof OracleHistoryUnavailable) {
          throw new SourceUnavailable(err.message, err.deterministic);
        }
        throw err;
      }
    },
  };
}
