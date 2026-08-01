"use client";

import { useMemo, useState } from "react";
import type { Address } from "viem";
import { MAX_POOLS, poolCandidateKey, type PoolCandidate } from "@/lib/data/pools";
import { fmtFeePct } from "@/lib/format";
import { TokenSearchSelect } from "@/components/manager/TokenSearchSelect";
import type { ListedToken } from "@/lib/data/tokenList";

const ZERO = "0x0000000000000000000000000000000000000000" as Address;

function sortPair(x: Address, y: Address): [Address, Address] {
  return x.toLowerCase() < y.toLowerCase() ? [x, y] : [y, x];
}

// Manual pool entry — pick two tokens by symbol (search over the chain token list), plus fee +
// tickSpacing. If the picked pair+fee matches a discovered pool, its tickSpacing + poolId are inherited.
// Builds a full PoolCandidate (symbols + decimals) so downstream range/preview logic has what it needs.
export function ManualPoolEntry({
  pools,
  onAdd,
  onRemove,
  tokens,
  chainId,
  feeDefault = 100,
  spacingDefault = 1,
  discovered = [],
}: {
  pools: PoolCandidate[];
  onAdd: (p: PoolCandidate) => void;
  onRemove: (key: string) => void;
  tokens: ListedToken[];
  chainId: number;
  feeDefault?: number;
  spacingDefault?: number;
  discovered?: PoolCandidate[];
}) {
  const [t0, setT0] = useState<ListedToken>();
  const [t1, setT1] = useState<ListedToken>();
  const [fee, setFee] = useState(String(feeDefault));
  const [spacing, setSpacing] = useState(String(spacingDefault));
  const full = pools.length >= MAX_POOLS;
  // Number.isInteger, not just > 0: a fractional fee or spacing cannot be encoded into a PoolKey.
  // The create page's manual form has always had this check and a comment claiming this one matched
  // it; it did not, so "1.5" was accepted here and produced an unencodable pool.
  const valid =
    !!t0 &&
    !!t1 &&
    t0.address.toLowerCase() !== t1.address.toLowerCase() &&
    Number.isInteger(Number(fee)) &&
    Number(fee) > 0 &&
    Number.isInteger(Number(spacing)) &&
    Number(spacing) > 0 &&
    !full;

  // Inherit tickSpacing + poolId from a discovered pool with the same pair + fee.
  const match = useMemo(() => {
    if (!t0 || !t1) return undefined;
    const [a, b] = sortPair(t0.address, t1.address);
    return discovered.find(
      (d) =>
        d.currency0.toLowerCase() === a.toLowerCase() &&
        d.currency1.toLowerCase() === b.toLowerCase() &&
        d.fee === Number(fee),
    );
  }, [t0, t1, fee, discovered]);

  function submit() {
    if (!t0 || !t1 || !valid) return;
    const [a] = sortPair(t0.address, t1.address);
    const tokA = a.toLowerCase() === t0.address.toLowerCase() ? t0 : t1;
    const tokB = tokA === t0 ? t1 : t0;
    onAdd({
      currency0: tokA.address,
      currency1: tokB.address,
      fee: Number(fee),
      tickSpacing: match ? match.tickSpacing : Number(spacing),
      hooks: ZERO,
      symbol0: tokA.symbol,
      symbol1: tokB.symbol,
      decimals0: tokA.decimals,
      decimals1: tokB.decimals,
      poolId: match?.poolId,
    });
    setT0(undefined);
    setT1(undefined);
  }

  const inputCls = "w-full rounded-[10px] border border-line2 bg-bg px-2.5 py-2 text-[13px] outline-none placeholder:text-tx3";
  return (
    <div className="space-y-3">
      <div className="text-[11.5px] text-tx3">Search tokens by symbol; currency0/1 are auto-sorted.</div>
      <div className="flex gap-2">
        <TokenSearchSelect tokens={tokens} value={t0} onSelect={setT0} chainId={chainId} excludeAddress={t1?.address} />
        <TokenSearchSelect tokens={tokens} value={t1} onSelect={setT1} chainId={chainId} excludeAddress={t0?.address} />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <input className={inputCls} inputMode="numeric" placeholder={`fee (e.g. ${feeDefault})`} value={fee} onChange={(e) => setFee(e.target.value)} />
        <input
          className={inputCls}
          inputMode="numeric"
          placeholder={`tickSpacing (e.g. ${spacingDefault})`}
          value={match ? String(match.tickSpacing) : spacing}
          disabled={!!match}
          onChange={(e) => setSpacing(e.target.value)}
        />
      </div>
      {match && <div className="text-[11px] text-tx3">Matches an existing pool — tickSpacing inherited.</div>}
      <button className="btn-soft w-full" disabled={!valid} onClick={submit}>
        {full ? `Max ${MAX_POOLS} pools` : "Add pool"}
      </button>

      {pools.length > 0 && (
        <div className="space-y-1.5">
          {pools.map((p) => (
            <div key={poolCandidateKey(p)} className="flex items-center gap-2 rounded-[11px] border border-line bg-bg px-3 py-2 text-[12.5px]">
              <span className="text-tx">{p.symbol0 ?? p.currency0.slice(0, 6)}/{p.symbol1 ?? p.currency1.slice(0, 6)}</span>
              <span className="num text-tx3">{fmtFeePct(p.fee)} · sp {p.tickSpacing}</span>
              <button className="ml-auto text-[16px] text-tx3 hover:text-danger" aria-label="Remove" onClick={() => onRemove(poolCandidateKey(p))}>×</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
