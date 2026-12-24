import type { Address } from "viem";
import { UniLensAbi } from "@abi/index";
import { deploymentAddresses } from "@/lib/contracts";
import { stablecoinsFor } from "@config/stablecoins";
import { maxLagBlocks } from "../config.js";
import { LedgerScanner, NATIVE, type LedgerClient } from "./scanner.js";
import { flowsUsd, ledgerAnswer, type LedgerAnswer, type LivePosition } from "./answer.js";
import { redactUrls } from "../../mcp/json.js";

type Client = LedgerClient & { readContract(args: unknown): Promise<unknown> };

/** How far behind the head the ledger may be and still answer as current: five minutes of chain time. */
const LAG_SECONDS = 300;

/**
 * The ledger scanners of every chain this process has an RPC and a deployment for, ticking in the
 * background, and the read that answers for one manager (task_289).
 */
export function makeLedger(opts: { clients: Map<number, unknown>; dir: string; log?: (s: string) => void }) {
  const scanners = new Map<number, LedgerScanner>();
  for (const [chainId, client] of opts.clients) {
    if (!deploymentAddresses(chainId)?.factory) continue;
    const s = new LedgerScanner({ chainId, client: client as LedgerClient, dir: opts.dir, log: opts.log });
    if (s.usable) scanners.set(chainId, s);
  }

  const loop = async (s: LedgerScanner) => {
    const atHead = await s.tick();
    // Prices of new deposits and withdrawals (task_300) — after the scan, never in its way.
    await s.priceFlows();
    // Back-to-back while backfilling, then once a minute; a failing RPC waits a minute too.
    setTimeout(() => void loop(s), atHead || s.lastError ? 60_000 : 1_000).unref();
  };

  return {
    start() {
      for (const s of scanners.values()) void loop(s);
    },

    status() {
      return [...scanners.values()].map((s) => ({ chainId: s.chainId, cursor: s.state.cursor, managers: s.state.managers.length, error: s.lastError, priceError: s.lastPriceError }));
    },

    async answer(chainId: number, manager: Address): Promise<LedgerAnswer & { currencies: string[]; noPrice: string[] } & ReturnType<typeof flowsUsd>> {
      const s = scanners.get(chainId);
      if (!s) throw new LedgerUnavailable(`no ledger for chain ${chainId}`);
      const client = opts.clients.get(chainId) as Client;
      const lens = deploymentAddresses(chainId)?.lens as Address | undefined;
      const cursor = BigInt(s.state.cursor);
      let head: bigint;
      try {
        head = await (client as LedgerClient).getBlockNumber();
      } catch (err) {
        // viem puts the RPC URL — and with it the provider key — into the message (task_291).
        const e = err as { shortMessage?: string; message?: string };
        throw new LedgerRpcUnavailable(redactUrls(String(e?.shortMessage ?? e?.message ?? "error")).slice(0, 160));
      }
      let live: LivePosition[] | undefined;
      let currencies: string[] = [];
      if (lens && s.state.managers.includes(manager.toLowerCase())) {
        try {
          const pos = (await client.readContract({ address: lens, abi: UniLensAbi, functionName: "positions", args: [manager], blockNumber: cursor })) as readonly {
            salt: `0x${string}`;
            tickLower: number;
            tickUpper: number;
            liquidity: bigint;
          }[];
          live = pos.map((p) => ({ salt: p.salt, tickLower: p.tickLower, tickUpper: p.tickUpper, liquidity: p.liquidity }));
        } catch {
          live = undefined;
        }
        try {
          const cfg = (await client.readContract({ address: lens, abi: UniLensAbi, functionName: "managerConfig", args: [manager, []] })) as {
            managed: readonly { currency: string }[];
          };
          // The manager's own currencies plus the chain's known stablecoins and native ETH — the same
          // set the app counts as idle (it probes those as `extraTokens`), so both sides agree.
          currencies = ledgerCurrencies(cfg.managed, (stablecoinsFor(chainId) ?? []) as readonly string[]);
        } catch {
          currencies = [];
        }
      }
      const lag = BigInt(maxLagBlocks(chainId, LAG_SECONDS) ?? 300);
      const a = ledgerAnswer(s.state, manager, live, head, lag + 10n);
      // Only the manager's own currencies count as deposits. Anyone can send a token to any address,
      // and managers receive lookalike-token "address poisoning" transfers (a fake sender one or two
      // characters off the owner's address) — valuing those would invent deposits. Native ETH stays
      // (task_298): the app counts ETH on any manager as idle, so its deposits must count too.
      if (currencies.length) {
        const keep = new Set(currencies);
        a.flowList = a.flowList.filter((f) => keep.has(f.currency));
        for (const k of Object.keys(a.flows)) if (!keep.has(k)) delete a.flows[k];
      }
      // Currencies the pricing pass tried and found no price for — apart from the ones it has not reached
      // yet, so the page can say "no price history for X" rather than "still pricing" forever.
      const noPrice = [...new Set(a.flowList.filter((f) => s.isUnpriceable(f)).map((f) => f.currency))];
      return { ...a, currencies, ...flowsUsd(a.flowList), noPrice };
    },
  };
}

/**
 * The currencies whose flows count (task_292, task_298): the manager's own, the chain's stablecoins
 * and native ETH, all lowercase, without duplicates — the set the app counts as idle. Native is always
 * in it: the app probes address(0) as an `extraTokens` candidate on every manager, so ETH on a stable
 * manager shows in the holdings and its deposit has to show in the flows, or "vs holding" reads it as
 * a gain. ERC-20s outside the set (address-poisoning lookalikes) are still dropped.
 */
export function ledgerCurrencies(managed: readonly { currency: string }[], stables: readonly string[]): string[] {
  return [...new Set([...managed.map((c) => c.currency.toLowerCase()), ...stables.map((a) => a.toLowerCase()), NATIVE])];
}

export class LedgerUnavailable extends Error {}

/** The chain's RPC could not be asked: transient, so a 503 rather than the 404 of "no ledger here". */
export class LedgerRpcUnavailable extends LedgerUnavailable {}
