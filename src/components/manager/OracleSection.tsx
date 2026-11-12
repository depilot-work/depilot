"use client";

import type { Address } from "viem";
import { useReadContracts } from "wagmi";
import { Notice } from "@/components/ui/Notice";
import { useSetPriceOracle } from "@/hooks/useSetPriceOracle";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { useToast } from "@/components/ui/Toast";
import { deploymentAddresses } from "@/lib/contracts";
import { CopyButton } from "@/components/CopyButton";
import { explorerAddrUrl } from "@/lib/format";
import { CHAIN_BY_ID } from "@config/chains";
import { ChainlinkPriceOracleAbi, UniLensAbi } from "@abi/index";
import { shortAddr } from "@/lib/format";
import { TxFeedback } from "@/components/ui/TxFeedback";
import type { SupportedChainId } from "@config/chains";

const ZERO = "0x0000000000000000000000000000000000000000";

// Price-oracle assignment, shown under the Operators tab of BOTH products. The oracle gates every
// operator action: since task_053 an operator's liquidity *add* is checked against it too, not only the
// realized price of a swap, so a manager without one has an operator that can do nothing. Owner actions
// bypass all of it.
//
// Three tolerances are shown because they answer different questions, and the last one is a cost rather
// than a limit: max deviation bounds the price a swap executed at; spot deviation bounds how far the
// pool may sit from the reference when liquidity is added; and the mid offset bounds how far the
// *midpoint of the range* may sit from the reference — which is the loss an operator accepts per
// operation, not a switch that closes a pool.
// `isOwner` undefined: not known yet (task_248) — neither the button nor the "owner only" line.
export function OracleSection({ manager, chainId, isOwner }: { manager: Address; chainId: number; isOwner: boolean | undefined }) {
  const toast = useToast();
  const defaultOracle = deploymentAddresses(chainId).oracle;
  const { current, refetchCurrent, setPriceOracle, ...tx } = useSetPriceOracle(manager, chainId);
  const { isPending, isConfirming, isConfirmed } = tx;
  useOnConfirmed(isConfirmed, () => {
    toast("Price oracle set");
    refetchCurrent();
  });

  // Preferred source is the lens, which answers for the oracle this manager is actually wired to and
  // carries the two add-side tolerances in one call. It is allowed to fail: a manager pointed at an
  // oracle deployed before those tolerances existed reverts here, and older lens deployments do not
  // have the call at all — so the direct reads below stay as the fallback rather than being deleted.
  const lens = deploymentAddresses(chainId).lens;
  const status = useReadContracts({
    contracts: lens
      ? [{ abi: UniLensAbi, address: lens, functionName: "oracleStatus", args: [manager], chainId: chainId as SupportedChainId }]
      : [],
    query: { enabled: !!lens },
  });
  const st = status.data?.[0]?.status === "success" ? (status.data[0].result as OracleStatus) : undefined;

  // The lens answers for the oracle this manager is WIRED to, and returns a zeroed struct when it is
  // wired to none. Those zeros are not tolerances — rendering them as "0.00%" says "no deviation
  // permitted", the opposite of "nothing is configured" — so the bounds are only read from it when an
  // oracle is actually attached.
  const wiredSt = st && st.oracle !== ZERO ? st : undefined;

  // With nothing wired, read the DEFAULT oracle instead and label the figures as such: what this
  // manager would be governed by once connected is more use than a row of dashes.
  const cfg = useReadContracts({
    contracts:
      defaultOracle && !wiredSt
        ? ([
            { abi: ChainlinkPriceOracleAbi, address: defaultOracle, functionName: "maxDeviationBps", chainId: chainId as SupportedChainId },
            { abi: ChainlinkPriceOracleAbi, address: defaultOracle, functionName: "maxSpotDeviationBps", chainId: chainId as SupportedChainId },
            { abi: ChainlinkPriceOracleAbi, address: defaultOracle, functionName: "maxMidOffsetBps", chainId: chainId as SupportedChainId },
            { abi: ChainlinkPriceOracleAbi, address: defaultOracle, functionName: "sequencerUptimeFeed", chainId: chainId as SupportedChainId },
            { abi: ChainlinkPriceOracleAbi, address: defaultOracle, functionName: "sequencerGracePeriod", chainId: chainId as SupportedChainId },
          ] as const)
        : [],
    query: { enabled: !!defaultOracle && !wiredSt },
  });
  const preview = !wiredSt && cfg.data?.[0]?.status === "success";
  const maxDevBps = wiredSt ? wiredSt.maxDeviationBps : (cfg.data?.[0]?.result as number | undefined);
  const maxSpotBps = wiredSt ? wiredSt.maxSpotDeviationBps : (cfg.data?.[1]?.result as number | undefined);
  const maxMidBps = wiredSt ? wiredSt.maxMidOffsetBps : (cfg.data?.[2]?.result as number | undefined);
  const seqFeed = wiredSt ? wiredSt.sequencerUptimeFeed : (cfg.data?.[3]?.result as Address | undefined);
  const grace = wiredSt ? wiredSt.sequencerGracePeriod : (cfg.data?.[4]?.result as number | undefined);
  const feedCount = wiredSt?.feeds.length;
  const explorer = CHAIN_BY_ID[chainId]?.blockExplorers?.default?.url;

  const wired = current && current !== ZERO ? (current as Address) : undefined;
  const isDefault = wired && defaultOracle && wired.toLowerCase() === defaultOracle.toLowerCase();
  const busy = isPending || isConfirming;

  return (
    <div className="card space-y-4 p-4">
      <div>
        <h2 className="font-display text-[15px] font-semibold">Price oracle</h2>
        <p className="mt-1 text-[12.5px] text-tx2">
          Guards every <strong>operator</strong> action — swaps and liquidity adds alike. An operator&apos;s
          call is rejected unless the oracle vouches for the price it executes at, where the pool sits, and
          where it parks the range. The owner bypasses all of it. With no oracle connected an operator
          can do nothing at all: the manager fails closed.
        </p>
      </div>

      <div className="space-y-2 rounded-[11px] border border-line bg-bg p-3.5 text-[13px]">
        <Row
          k="Wired oracle"
          v={
            wired ? (
              <AddressValue addr={wired} explorer={explorer} suffix={isDefault ? "(default)" : undefined} />
            ) : (
              "none — an operator can do nothing"
            )
          }
        />
        <Row
          k="Default oracle"
          v={defaultOracle ? <AddressValue addr={defaultOracle} explorer={explorer} /> : "not deployed on this chain"}
        />
        {/* With nothing wired these are the default oracle's figures, not this manager's — said in the
            key rather than left for the reader to assume. Nothing here is ever a bare 0.00%: a bound
            that does not exist yet is a dash. */}
        <Row k={`Max deviation · swap${preview ? " (default)" : ""}`} v={bps(maxDevBps)} />
        <Row k={`Max deviation · pool vs reference${preview ? " (default)" : ""}`} v={bps(maxSpotBps)} />
        <Row k={`Max range offset · accepted per operation${preview ? " (default)" : ""}`} v={bps(maxMidBps)} />
        <Row k="Feeds configured" v={feedCount !== undefined ? String(feedCount) : wiredSt ? "…" : "—"} />
        <Row
          k="Sequencer feed"
          v={
            seqFeed && seqFeed !== ZERO ? (
              <span className="inline-flex items-center gap-1.5">
                <AddressValue addr={seqFeed} explorer={explorer} />
                <span className="text-tx3">· grace {grace ?? "…"}s</span>
              </span>
            ) : (
              "none (L1 / unsupported L2)"
            )
          }
        />
      </div>

      {!wired && (
        <Notice tone="warn">
          No oracle is connected to this manager, so an operator can do nothing at all — not a swap, not
          a liquidity add. The figures above are the default oracle&apos;s, for reference.
        </Notice>
      )}

      {st && (
        <p className="text-[12.5px] text-tx2">
          The range offset is not a filter on pools — a narrow range at a fair price is legal at any tick
          spacing. It bounds where an operator may park liquidity relative to the reference, and that
          distance is what the manager accepts as the cost of the operation. After a real price move the
          freed capital is one-sided, so the honest path is a pre-swap and then a centred re-add; a
          one-sided re-add wider than twice this figure is rejected.
        </p>
      )}

      {isOwner && defaultOracle && !isDefault && (
        <button className="btn-accent" disabled={busy} onClick={() => setPriceOracle(defaultOracle)}>
          {isPending ? "Confirm in wallet…" : isConfirming ? "Setting…" : "Use default oracle"}
        </button>
      )}
      {isOwner === false && <Notice>Only the manager owner can wire the oracle.</Notice>}
      <TxFeedback status={tx} what="wiring the oracle" chainId={chainId} />
    </div>
  );
}

// The lens answers with the tolerances of the oracle this manager is wired to, not of the default one.
type OracleStatus = {
  oracle: Address;
  isChainlinkLike: boolean;
  maxDeviationBps: number;
  maxSpotDeviationBps: number;
  maxMidOffsetBps: number;
  sequencerUptimeFeed: Address;
  sequencerGracePeriod: number;
  feeds: readonly { currency: Address; aggregator: Address; heartbeat: number; feedDecimals: number; tokenDecimals: number }[];
};

// Basis points as a percentage. Both "unknown" and zero print as a dash rather than "0.00%": an oracle
// that predates a bound reports nothing for it, and one that reports zero has it unset — a literal
// zero tolerance would reject every operation, which is not what a fresh deployment means. Either way
// "0.00%" would read as a deliberate, infinitely tight limit, which is the opposite of the truth.
function bps(v: number | undefined): string {
  return v === undefined || v === 0 ? "—" : `${(v / 100).toFixed(2)}%`;
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-tx3">{k}</span>
      <span className="num text-tx">{v}</span>
    </div>
  );
}

// An address nobody can copy or open is a decoration. Both are one click here: the copy takes the FULL
// address, not the shortened form on screen, and the link goes to this chain's explorer — absent on a
// chain that has none configured rather than pointing somewhere wrong.
function AddressValue({ addr, explorer, suffix }: { addr: Address; explorer?: string; suffix?: string }) {
  const href = explorerAddrUrl(explorer, addr);
  return (
    <span className="inline-flex items-center gap-1.5">
      {href ? (
        <a className="underline decoration-line2 underline-offset-2 hover:text-accent" href={href} target="_blank" rel="noopener noreferrer" title="Open in the block explorer">
          {shortAddr(addr, 8, 6)}
        </a>
      ) : (
        shortAddr(addr, 8, 6)
      )}
      <CopyButton value={addr} title="Copy address" />
      {suffix && <span className="text-tx3">{suffix}</span>}
    </span>
  );
}
