"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { BackLink } from "@/components/BackLink";
import { isAddress, type Address } from "viem";
import { useAccount, useChainId } from "wagmi";
import { isVolatileCapable } from "@/lib/contracts";
import { useMode } from "@/mode/ModeProvider";
import { usePoolDiscovery } from "@/hooks/usePoolDiscovery";
import { useCreateVolatileManager } from "@/hooks/useCreateVolatileManager";
import { type PoolCandidate } from "@/lib/data/pools";
import { track } from "@/lib/analytics";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { Notice } from "@/components/ui/Notice";
import { fmtAprWindow, fmtUsd, shortAddr } from "@/lib/format";
import { encodeManagerName, nameByteLength, MAX_NAME_BYTES } from "@/lib/name";
import type { PoolKey } from "@/lib/types";

const MAX_POOLS = 8;
const ZERO: Address = "0x0000000000000000000000000000000000000000";

export default function CreateVolatilePage() {
  const router = useRouter();
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const { mode } = useMode();
  const capable = isVolatileCapable(chainId);
  const advanced = mode === "advanced";

  const [ownerOverride, setOwnerOverride] = useState<string>("");
  const owner = (advanced && isAddress(ownerOverride) ? ownerOverride : address) as Address | undefined;

  const [name, setName] = useState<string>("");
  const nameTooLong = nameByteLength(name) > MAX_NAME_BYTES;

  const [selected, setSelected] = useState<PoolCandidate[]>([]);
  // Volatile discovery: any hookless pair (not stable-filtered).
  const discovery = usePoolDiscovery(chainId, false);

  const key = (p: { currency0: Address; currency1: Address; fee: number }) =>
    `${p.currency0.toLowerCase()}-${p.currency1.toLowerCase()}-${p.fee}`;

  // Volatile init takes pool KEYS only — no per-pool ranges (ranges are chosen per allocate call).
  const pools: PoolKey[] = useMemo(
    () =>
      selected.map((s) => ({
        currency0: s.currency0,
        currency1: s.currency1,
        fee: s.fee,
        tickSpacing: s.tickSpacing,
        hooks: ZERO,
      })),
    [selected],
  );

  const { predictedAddress, create, hash, isPending, isConfirming, isConfirmed, createdAddress, error } =
    useCreateVolatileManager({ owner, chainId, name: encodeManagerName(name), pools });

  useOnConfirmed(isConfirmed && !!createdAddress, () => {
    track("create_manager", { chain_id: chainId, pool_count: selected.length, manager: createdAddress });
    router.push(`/manager/${chainId}/${createdAddress}`);
  });

  function addPool(p: PoolCandidate) {
    if (selected.length >= MAX_POOLS) return;
    if (selected.some((s) => key(s) === key(p))) return;
    setSelected([...selected, p]);
  }
  function removePool(i: number) {
    setSelected(selected.filter((_, idx) => idx !== i));
  }

  const canSubmit = !!owner && pools.length > 0 && !nameTooLong && !isPending && !isConfirming;

  if (!isConnected) return <Notice>Connect a wallet to create a manager.</Notice>;
  if (!capable) return <Notice tone="warn">Volatile managers aren&apos;t deployed on this chain yet.</Notice>;

  return (
    <div className="space-y-5">
      <BackLink />
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Create volatile manager</h1>
        <Link href="/create" className="text-xs text-muted underline">
          Stable manager →
        </Link>
      </div>

      <Section title="Name">
        <input
          className={`w-full rounded-md border bg-panel-2 p-2 text-sm ${nameTooLong ? "border-danger" : "border-border"}`}
          placeholder="My volatile vault"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <p className={`mt-1 text-xs ${nameTooLong ? "text-danger" : "text-muted"}`}>
          {nameTooLong
            ? `Too long — max ${MAX_NAME_BYTES} bytes (${nameByteLength(name)}).`
            : "Optional · stored on-chain · leave blank for the default name."}
        </p>
      </Section>

      {advanced && (
        <Section title="Owner (advanced)">
          <input
            className="w-full rounded-md border border-border bg-panel-2 p-2 num text-sm"
            placeholder={address ?? "0x…"}
            value={ownerOverride}
            onChange={(e) => setOwnerOverride(e.target.value)}
          />
          <p className="mt-1 text-xs text-muted">Defaults to the connected wallet. Receives the singleton NFT.</p>
        </Section>
      )}

      <Section title="Pools">
        <p className="mb-2 text-xs text-muted">
          Volatile pools hold many positions per pool; you set the price range per allocation, not here.
        </p>
        <DiscoveryList discovery={discovery} advanced={advanced} onAdd={addPool} selectedKeys={selected.map(key)} />
        {advanced && <ManualPoolForm onAdd={addPool} />}
      </Section>

      <Section title={`Selected (${selected.length}/${MAX_POOLS})`}>
        {selected.length === 0 ? (
          <p className="text-muted">No pools selected.</p>
        ) : (
          <div className="space-y-2">
            {selected.map((s, i) => (
              <div key={key(s)} className="panel flex items-center justify-between gap-3 p-3">
                <div className="text-sm">
                  <span className="text-fg">
                    {s.symbol0 ?? shortAddr(s.currency0)}/{s.symbol1 ?? shortAddr(s.currency1)}
                  </span>
                  <span className="ml-2 text-xs text-muted">
                    {s.fee / 10000}% · spacing {s.tickSpacing}
                  </span>
                </div>
                <button className="btn text-danger" onClick={() => removePool(i)}>
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
      </Section>

      <div className="panel space-y-2 p-4">
        <div className="text-sm text-muted">
          Predicted address: <span className="num text-fg">{predictedAddress ? predictedAddress : "…"}</span>
        </div>
        <button className="btn btn-accent" disabled={!canSubmit} onClick={() => create()}>
          {isPending ? "Confirm in wallet…" : isConfirming ? "Creating…" : "Create volatile manager"}
        </button>
        {hash && <div className="num text-xs text-muted">tx: {hash}</div>}
        {error && <div className="text-xs text-danger">{(error as Error).message}</div>}
      </div>
    </div>
  );
}

function DiscoveryList({
  discovery,
  advanced,
  onAdd,
  selectedKeys,
}: {
  discovery: ReturnType<typeof usePoolDiscovery>;
  advanced: boolean;
  onAdd: (p: PoolCandidate) => void;
  selectedKeys: string[];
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
  if (pools.length === 0) return <p className="text-muted">No hookless pools found.</p>;

  const k = (p: PoolCandidate) => `${p.currency0.toLowerCase()}-${p.currency1.toLowerCase()}-${p.fee}`;
  const shown = pools.slice(0, 16); // already TVL-desc
  return (
    <>
      {!advanced && <p className="mb-2 text-xs text-muted">Most liquid pools on this chain.</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        {shown.map((p) => {
          const added = selectedKeys.includes(k(p));
          return (
            <button
              key={p.poolId ?? k(p)}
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

function ManualPoolForm({ onAdd }: { onAdd: (p: PoolCandidate) => void }) {
  const [c0, setC0] = useState("");
  const [c1, setC1] = useState("");
  const [fee, setFee] = useState("3000");
  const [spacing, setSpacing] = useState("60");
  // A blank fee/spacing parses to 0 and produces a pool key that cannot be encoded — block it here.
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
    const [a, b] = c0.toLowerCase() < c1.toLowerCase() ? [c0, c1] : [c1, c0];
    onAdd({ currency0: a as Address, currency1: b as Address, fee: Number(fee), tickSpacing: Number(spacing), hooks: ZERO });
    setC0("");
    setC1("");
  }

  return (
    <div className="panel mt-2 space-y-2 p-3">
      <div className="text-xs text-muted">Manual pool (hookless). currency0/1 auto-sorted.</div>
      <div className="grid grid-cols-2 gap-2">
        <input className="rounded-md border border-border bg-panel-2 p-2 num text-xs" placeholder="currency0 0x…" value={c0} onChange={(e) => setC0(e.target.value)} />
        <input className="rounded-md border border-border bg-panel-2 p-2 num text-xs" placeholder="currency1 0x…" value={c1} onChange={(e) => setC1(e.target.value)} />
        <input className="rounded-md border border-border bg-panel-2 p-2 num text-xs" placeholder="fee (e.g. 3000)" value={fee} onChange={(e) => setFee(e.target.value)} />
        <input className="rounded-md border border-border bg-panel-2 p-2 num text-xs" placeholder="tickSpacing (e.g. 60)" value={spacing} onChange={(e) => setSpacing(e.target.value)} />
      </div>
      <button className="btn" disabled={!valid} onClick={submit}>
        Add pool
      </button>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold text-muted">{title}</h2>
      {children}
    </section>
  );
}
