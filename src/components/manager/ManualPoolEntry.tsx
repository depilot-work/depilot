"use client";

import { useState } from "react";
import { isAddress } from "viem";
import { MAX_POOLS, poolCandidateKey, type PoolCandidate } from "@/lib/data/pools";
import { fmtFeePct, shortAddr } from "@/lib/format";

// Manual pool entry — add a hookless stable pool by its PoolKey fields. Works on any chain (no
// discovery source needed), so it's the create path on networks without pool discovery and a
// complement to Presets/Select elsewhere.
export function ManualPoolEntry({
  pools,
  onAdd,
  onRemove,
}: {
  pools: PoolCandidate[];
  onAdd: (c0: string, c1: string, fee: number, tickSpacing: number) => void;
  onRemove: (key: string) => void;
}) {
  const [c0, setC0] = useState("");
  const [c1, setC1] = useState("");
  const [fee, setFee] = useState("100");
  const [spacing, setSpacing] = useState("1");
  const full = pools.length >= MAX_POOLS;
  const valid =
    isAddress(c0) && isAddress(c1) && c0.toLowerCase() !== c1.toLowerCase() && Number(fee) > 0 && Number(spacing) > 0 && !full;

  function submit() {
    if (!valid) return;
    onAdd(c0, c1, Number(fee), Number(spacing));
    setC0("");
    setC1("");
  }

  const inputCls =
    "w-full rounded-[11px] border border-line2 bg-bg px-3 py-2.5 text-[13px] outline-none placeholder:text-tx3";
  return (
    <div className="space-y-3">
      <div className="text-[11.5px] text-tx3">Add a hookless stable pool by its tokens and fee. currency0/1 are auto-sorted.</div>
      <input className={inputCls} placeholder="currency0  0x…" value={c0} onChange={(e) => setC0(e.target.value)} />
      <input className={inputCls} placeholder="currency1  0x…" value={c1} onChange={(e) => setC1(e.target.value)} />
      <div className="grid grid-cols-2 gap-2">
        <input className={inputCls} inputMode="numeric" placeholder="fee (e.g. 100)" value={fee} onChange={(e) => setFee(e.target.value)} />
        <input className={inputCls} inputMode="numeric" placeholder="tickSpacing (e.g. 1)" value={spacing} onChange={(e) => setSpacing(e.target.value)} />
      </div>
      <button className="btn-soft w-full" disabled={!valid} onClick={submit}>
        {full ? `Max ${MAX_POOLS} pools` : "Add pool"}
      </button>

      {pools.length > 0 && (
        <div className="space-y-1.5">
          {pools.map((p) => (
            <div key={poolCandidateKey(p)} className="flex items-center gap-2 rounded-[11px] border border-line bg-bg px-3 py-2 text-[12.5px]">
              <span className="num">{shortAddr(p.currency0, 6, 4)} / {shortAddr(p.currency1, 6, 4)}</span>
              <span className="num text-tx3">{fmtFeePct(p.fee)} · sp {p.tickSpacing}</span>
              <button className="ml-auto text-[16px] text-tx3 hover:text-danger" aria-label="Remove" onClick={() => onRemove(poolCandidateKey(p))}>×</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
