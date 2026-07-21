"use client";

import { useMemo, useState } from "react";
import { isAddress, getAddress, type Address } from "viem";
import { TokenGlyphStack } from "@/components/ui/TokenGlyph";
import type { ListedToken } from "@/lib/data/tokenList";

// Token picker with symbol search over the chain's token list. A valid pasted address not in the list
// becomes a synthetic "custom" token (decimals default 18 — Volatile ignores decimals; Stable recenters
// on the live tick), so tokens the list misses are still usable.
export function TokenSearchSelect({
  tokens,
  value,
  onSelect,
  chainId,
  placeholder = "Search symbol or paste address…",
  excludeAddress,
}: {
  tokens: ListedToken[];
  value?: ListedToken;
  onSelect: (t: ListedToken) => void;
  chainId: number;
  placeholder?: string;
  excludeAddress?: Address;
}) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    const base = excludeAddress ? tokens.filter((t) => t.address.toLowerCase() !== excludeAddress.toLowerCase()) : tokens;
    if (!s) return base.slice(0, 50);
    const exact = base.filter((t) => t.symbol.toLowerCase() === s);
    const partial = base.filter(
      (t) => t.symbol.toLowerCase() !== s && (t.symbol.toLowerCase().includes(s) || t.name.toLowerCase().includes(s) || t.address.toLowerCase() === s),
    );
    return [...exact, ...partial].slice(0, 50);
  }, [q, tokens, excludeAddress]);

  const rawEscape: ListedToken | undefined = useMemo(() => {
    const s = q.trim();
    if (!isAddress(s)) return undefined;
    const a = getAddress(s);
    if (tokens.some((t) => t.address.toLowerCase() === a.toLowerCase())) return undefined;
    return { address: a, symbol: `${s.slice(0, 6)}…${s.slice(-4)}`, name: "Custom token", decimals: 18 };
  }, [q, tokens]);

  function pick(t: ListedToken) {
    onSelect(t);
    setQ("");
    setOpen(false);
  }

  return (
    <div className="relative flex-1">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 rounded-[10px] border border-line2 bg-bg px-2.5 py-2 text-[13px]"
      >
        {value ? (
          <>
            <TokenGlyphStack tokens={[{ address: value.address, symbol: value.symbol }]} chainId={chainId} size={18} />
            <span className="text-tx">{value.symbol}</span>
          </>
        ) : (
          <span className="text-tx3">Select token…</span>
        )}
        <span className="ml-auto text-tx3">▾</span>
      </button>
      {open && (
        <div className="absolute z-20 mt-1 w-full rounded-[10px] border border-line2 bg-bg p-1 shadow-lg">
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={placeholder}
            className="mb-1 w-full rounded-[8px] bg-s2 px-2 py-1.5 text-[13px] outline-none placeholder:text-tx3"
          />
          <div className="max-h-56 overflow-y-auto">
            {rawEscape && <Row t={rawEscape} chainId={chainId} onClick={() => pick(rawEscape)} custom />}
            {filtered.map((t) => (
              <Row key={t.address} t={t} chainId={chainId} onClick={() => pick(t)} />
            ))}
            {filtered.length === 0 && !rawEscape && (
              <div className="p-2 text-[12px] text-tx3">No match. Paste a token address.</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Row({ t, chainId, onClick, custom }: { t: ListedToken; chainId: number; onClick: () => void; custom?: boolean }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full items-center gap-2 rounded-[8px] p-1.5 text-left text-[13px] hover:bg-s3">
      <TokenGlyphStack tokens={[{ address: t.address, symbol: t.symbol }]} chainId={chainId} size={18} />
      <span className="text-tx">{t.symbol}</span>
      <span className="ml-1 truncate text-[11px] text-tx3">{custom ? "custom" : t.name}</span>
    </button>
  );
}
