"use client";

import { erc20Abi, type Address } from "viem";
import { useReadContracts } from "wagmi";
import { useManagerInfo } from "@/hooks/useManagerInfo";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { TokenIcon } from "@/components/TokenIcon";
import { ENVELOP_URL } from "@config/app";
import { fmtUsd, stableToUsd } from "@/lib/format";
import type { SupportedChainId } from "@config/chains";

// Compact, de-emphasized protocol-treasury readout (assets accrued from the 10% fee) + brand line.
export function TreasuryFooter({ manager, chainId }: { manager: Address; chainId: number }) {
  const { data: info } = useManagerInfo(manager, chainId);
  const treasury = info?.treasury;
  const stables = info?.managedStables ?? [];
  const { get } = useTokenMetas(stables, chainId);

  const balances = useReadContracts({
    contracts: stables.map((a) => ({
      abi: erc20Abi,
      address: a,
      functionName: "balanceOf",
      args: treasury ? [treasury] : undefined,
      chainId: chainId as SupportedChainId,
    })),
    query: { enabled: !!treasury && stables.length > 0 },
  });

  const rows = stables
    .map((a, i) => {
      const bal = (balances.data?.[i]?.result as bigint | undefined) ?? 0n;
      const usd = stableToUsd(bal, get(a).decimals);
      return { address: a, symbol: get(a).symbol, usd };
    })
    .filter((r) => r.usd > 0);
  const total = rows.reduce((s, r) => s + r.usd, 0);

  return (
    <footer className="mt-12 flex flex-wrap items-center justify-between gap-6 border-t border-line pt-6">
      <div className="flex flex-wrap items-center gap-3.5">
        <div className="flex flex-col gap-px">
          <span className="text-[10.5px] font-semibold uppercase tracking-[.07em] text-tx3">Protocol Treasury</span>
          <span className="num text-[13px] font-semibold text-tx2">{fmtUsd(total)}</span>
        </div>
        {rows.length > 0 && <div className="h-6 w-px bg-line" />}
        <div className="flex flex-wrap items-center gap-2">
          {rows.map((r) => (
            <div key={r.address} className="flex items-center gap-1.5 rounded-[8px] border border-line bg-s1 py-1 pl-1.5 pr-2.5">
              <TokenIcon address={r.address} symbol={r.symbol} chainId={chainId} size={20} />
              <span className="num text-[11px] text-tx3">{fmtUsd(r.usd)}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="whitespace-nowrap text-[12.5px] text-tx3">
        Powered by{" "}
        <a href={ENVELOP_URL} target="_blank" rel="noopener noreferrer" className="font-semibold text-tx2 hover:text-accent">
          Envelop
        </a>
      </div>
    </footer>
  );
}
