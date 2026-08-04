"use client";

import { useState, type ReactNode } from "react";
import { isAddress, type Address } from "viem";
import { IntegerInput } from "@/components/ui/IntegerInput";
import { fmtAprWindow, fmtUsd } from "@/lib/format";
import { MAX_NAME_BYTES, nameByteLength } from "@/lib/name";
import type { PoolCandidate } from "@/lib/data/pools";
import type { usePoolDiscovery } from "@/hooks/usePoolDiscovery";

// The create wizard's shared shell. /create and /create/volatile were ~85% the same file: the name
// field, the advanced owner override, the discovery grid, the manual-pool form, the selected list
// chrome and the submit panel were all near-verbatim copies, differing in a couple of strings and the
// manual form's defaults. Only the genuinely product-specific parts stay in the pages — Stable's
// per-pool tick range and its live-tick submit gate, Volatile's "range is per allocation" note.

export const ZERO: Address = "0x0000000000000000000000000000000000000000";
/** Both managers cap at 8 pools on-chain. */
export const MAX_POOLS = 8;

/** Selection identity for a candidate: the sorted pair plus the fee. */
export const poolKeyOf = (p: { currency0: Address; currency1: Address; fee: number }) =>
  `${p.currency0.toLowerCase()}-${p.currency1.toLowerCase()}-${p.fee}`;

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold text-muted">{title}</h2>
      {children}
    </section>
  );
}

/** The on-chain name is byte-bounded; both the field's hint and the submit gate need this answer. */
export const isNameTooLong = (name: string) => nameByteLength(name) > MAX_NAME_BYTES;

export function NameField({
  name,
  onChange,
  placeholder,
}: {
  name: string;
  onChange: (v: string) => void;
  placeholder: string;
}) {
  const tooLong = isNameTooLong(name);
  return (
    <Section title="Name">
      <input
        className={`w-full rounded-md border bg-panel-2 p-2 text-sm ${tooLong ? "border-danger" : "border-border"}`}
        placeholder={placeholder}
        value={name}
        onChange={(e) => onChange(e.target.value)}
      />
      <p className={`mt-1 text-xs ${tooLong ? "text-danger" : "text-muted"}`}>
        {tooLong
          ? `Too long — max ${MAX_NAME_BYTES} bytes (${nameByteLength(name)}).`
          : "Optional · stored on-chain · leave blank for the default name."}
      </p>
    </Section>
  );
}

export function OwnerField({
  value,
  onChange,
  connected,
}: {
  value: string;
  onChange: (v: string) => void;
  connected?: Address;
}) {
  return (
    <Section title="Owner (advanced)">
      <input
        className="w-full rounded-md border border-border bg-panel-2 p-2 num text-sm"
        placeholder={connected ?? "0x…"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <p className="mt-1 text-xs text-muted">Defaults to the connected wallet. Receives the singleton NFT.</p>
    </Section>
  );
}

export function DiscoveryList({
  discovery,
  advanced,
  onAdd,
  selectedKeys,
  heading,
  emptyState,
}: {
  discovery: ReturnType<typeof usePoolDiscovery>;
  advanced: boolean;
  onAdd: (p: PoolCandidate) => void;
  selectedKeys: string[];
  /** Shown above the grid in Lite mode — Stable says "stable pools", Volatile says "pools". */
  heading: string;
  /** Stable renders the diagnostic NoPoolsFound; Volatile a one-liner. */
  emptyState: ReactNode;
}) {
  if (!discovery.hasSource) {
    return (
      <p className="text-sm text-warn">
        No pool index on this chain.{" "}
        {advanced ? "Add pools manually below." : "Switch to Advanced mode to add pools manually."}
      </p>
    );
  }
  if (discovery.isLoading) return <p className="text-muted">Discovering pools…</p>;
  if (discovery.error) return <p className="text-danger">Discovery failed: {String(discovery.error)}</p>;
  const pools = discovery.data ?? [];
  if (pools.length === 0) return <>{emptyState}</>;

  const shown = pools.slice(0, 16); // already TVL-desc
  return (
    <>
      {!advanced && <p className="mb-2 text-xs text-muted">{heading}</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        {shown.map((p) => {
          const added = selectedKeys.includes(poolKeyOf(p));
          return (
            <button
              key={p.poolId ?? poolKeyOf(p)}
              disabled={added}
              onClick={() => onAdd(p)}
              className="panel flex items-center justify-between p-3 text-left transition-colors hover:border-accent disabled:opacity-40"
            >
              <span className="text-sm text-fg">
                {p.symbol0}/{p.symbol1} <span className="text-xs text-muted">{p.fee / 10000}%</span>
              </span>
              <span className="flex items-baseline gap-2">
                <span className="num text-xs text-accent">{fmtAprWindow(p.aprPct, p.aprWindowDays)}</span>
                <span className="num text-xs text-muted">{p.tvlUsd ? fmtUsd(p.tvlUsd) : ""}</span>
              </span>
            </button>
          );
        })}
      </div>
    </>
  );
}

export function ManualPoolForm({
  onAdd,
  defaultFee,
  defaultSpacing,
}: {
  onAdd: (p: PoolCandidate) => void;
  defaultFee: string;
  defaultSpacing: string;
}) {
  const [c0, setC0] = useState("");
  const [c1, setC1] = useState("");
  const [fee, setFee] = useState(defaultFee);
  const [spacing, setSpacing] = useState(defaultSpacing);
  // fee/spacing are as load-bearing as the addresses: a blank spacing is Number("") === 0, which makes
  // the pool's default range NaN (see rangeAroundTick), and NaN reaches viem's int24 encoder as
  // BigInt(NaN) — a RangeError thrown mid-render.
  const valid =
    isAddress(c0) &&
    isAddress(c1) &&
    c0.toLowerCase() !== c1.toLowerCase() &&
    Number.isInteger(Number(fee)) &&
    Number(fee) > 0 &&
    Number.isInteger(Number(spacing)) &&
    Number(spacing) > 0;

  function submit() {
    if (!valid) return;
    // PoolKey requires currency0 < currency1.
    const [a, b] = c0.toLowerCase() < c1.toLowerCase() ? [c0, c1] : [c1, c0];
    onAdd({
      currency0: a as Address,
      currency1: b as Address,
      fee: Number(fee),
      tickSpacing: Number(spacing),
      hooks: ZERO,
    });
    setC0("");
    setC1("");
  }

  return (
    <div className="panel mt-2 space-y-2 p-3">
      <div className="text-xs text-muted">Manual pool (hookless). currency0/1 auto-sorted.</div>
      <div className="grid grid-cols-2 gap-2">
        <input className="rounded-md border border-border bg-panel-2 p-2 num text-xs" placeholder="currency0 0x…" value={c0} onChange={(e) => setC0(e.target.value)} />
        <input className="rounded-md border border-border bg-panel-2 p-2 num text-xs" placeholder="currency1 0x…" value={c1} onChange={(e) => setC1(e.target.value)} />
        <input className="rounded-md border border-border bg-panel-2 p-2 num text-xs" placeholder={`fee (e.g. ${defaultFee})`} value={fee} onChange={(e) => setFee(e.target.value)} />
        <input className="rounded-md border border-border bg-panel-2 p-2 num text-xs" placeholder={`tickSpacing (e.g. ${defaultSpacing})`} value={spacing} onChange={(e) => setSpacing(e.target.value)} />
      </div>
      <button className="btn" disabled={!valid} onClick={submit}>
        Add pool
      </button>
    </div>
  );
}

export function TickInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="flex items-center gap-1 text-xs text-muted">
      {label}
      <IntegerInput
        className="w-20 rounded-md border border-border bg-panel-2 p-1 num"
        aria-label={label}
        value={value}
        onChange={onChange}
      />
    </label>
  );
}

export function SubmitPanel({
  predictedAddress,
  canSubmit,
  onSubmit,
  label,
  hash,
  error,
  reverted,
}: {
  predictedAddress?: Address;
  canSubmit: boolean;
  onSubmit: () => void;
  /** Already resolved by the caller — the wallet/creating/reading-prices states differ per product. */
  label: string;
  hash?: string;
  error?: unknown;
  /** Mined and reverted. Carries no `error` (the write succeeded), so without this the panel is mute. */
  reverted?: boolean;
}) {
  return (
    <div className="panel space-y-2 p-4">
      <div className="text-sm text-muted">
        Predicted address: <span className="num text-fg">{predictedAddress ? predictedAddress : "…"}</span>
      </div>
      <button className="btn btn-accent" disabled={!canSubmit} onClick={onSubmit}>
        {label}
      </button>
      {hash && <div className="num text-xs text-muted">tx: {hash}</div>}
      {error != null && <div className="text-xs text-danger">{(error as Error).message}</div>}
      {reverted && error == null && (
        <div className="text-xs text-danger">
          The transaction reverted — no manager was created. Nothing changed on chain; retrying is safe.
        </div>
      )}
    </div>
  );
}
