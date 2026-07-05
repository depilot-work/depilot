"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useAccount } from "wagmi";
import { isAddress, type Address } from "viem";
import { usePoolDiscovery } from "@/hooks/usePoolDiscovery";
import { usePoolsLiquidity } from "@/hooks/usePoolsLiquidity";
import { useCreateManager } from "@/hooks/useCreateManager";
import { defaultTickRange, rangeAroundTick, type PoolCandidate } from "@/lib/data/pools";
import { poolIdOf } from "@/lib/planner/allocate";
import { track } from "@/lib/analytics";
import { Modal } from "@/components/ui/Modal";
import { TokenGlyphStack } from "@/components/ui/TokenGlyph";
import { CheckIcon } from "@/components/ui/Icon";
import { Notice } from "@/components/ui/Notice";
import { chainShort } from "@config/chainMeta";
import { CHAIN_BY_ID } from "@config/chains";
import { friendlyError } from "@/lib/errors";
import { fmtFeePct, shortAddr } from "@/lib/format";
import { encodeManagerName, nameByteLength, MAX_NAME_BYTES } from "@/lib/name";
import type { PoolConfig } from "@/lib/types";

const ZERO: Address = "0x0000000000000000000000000000000000000000";
const MAX_POOLS = 8; // StableLPManager caps a manager at 8 pools
const PRESETS = [
  { key: "conservative", label: "Conservative", n: 1 },
  { key: "balanced", label: "Balanced", n: 2 },
  { key: "aggressive", label: "Aggressive", n: 3 },
] as const;
type Mode = "presets" | "select" | "manual";

const poolKey = (p: PoolCandidate) => `${p.currency0}-${p.currency1}-${p.fee}`;

// TVL-weighted average fee APR (%) across a preset's pools; undefined if none carry APR data.
function presetAprPct(pools: PoolCandidate[]): number | undefined {
  const withApr = pools.filter((p) => p.aprPct != null && (p.tvlUsd ?? 0) > 0);
  const totTvl = withApr.reduce((s, p) => s + (p.tvlUsd ?? 0), 0);
  if (totTvl <= 0) return undefined;
  return withApr.reduce((s, p) => s + p.aprPct! * (p.tvlUsd ?? 0), 0) / totTvl;
}

export function CreateManagerModal({ open, chainId, onClose }: { open: boolean; chainId: number; onClose: () => void }) {
  const router = useRouter();
  const { address } = useAccount();
  const discovery = usePoolDiscovery(chainId, true);
  // No served pool-discovery subgraph on this chain (e.g. Ethereum/Arbitrum/Base): Presets and
  // Select-pools are "coming soon"; only Unichain is live. Users add pools manually via /create.
  const comingSoon = !discovery.hasSource;
  const candidates = discovery.data ?? [];

  const [step, setStep] = useState(1);
  const [name, setName] = useState("");
  const [mode, setMode] = useState<Mode>("presets");
  const [preset, setPreset] = useState<(typeof PRESETS)[number]["key"]>("balanced");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [manualPools, setManualPools] = useState<PoolCandidate[]>([]);

  const { create, isPending, isConfirming, isConfirmed, createdAddress, error, reset } = useCreateManager(address, chainId);

  // reset when (re)opened; chains without discovery open straight into the Manual tab
  useEffect(() => {
    if (open) {
      setStep(1);
      setName("");
      setMode(comingSoon ? "manual" : "presets");
      setPreset("balanced");
      setPicked(new Set());
      setManualPools([]);
      reset();
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (isConfirmed && createdAddress) {
      track("create_manager", { chain_id: chainId, pool_count: selected.length, manager: createdAddress });
      setStep(4);
    }
  }, [isConfirmed, createdAddress]); // eslint-disable-line react-hooks/exhaustive-deps

  const selected: PoolCandidate[] = useMemo(() => {
    if (mode === "manual") return manualPools;
    if (mode === "presets") {
      const n = PRESETS.find((p) => p.key === preset)?.n ?? 1;
      return candidates.slice(0, n);
    }
    return candidates.filter((c) => picked.has(poolKey(c)));
  }, [mode, preset, picked, manualPools, candidates]);

  const count = selected.length;

  // Live tick per selected pool → range centered on the price (handles cross-decimal / depeg).
  const selectedPoolIds = useMemo(
    () => selected.map((c) => poolIdOf({ currency0: c.currency0, currency1: c.currency1, fee: c.fee, tickSpacing: c.tickSpacing, hooks: ZERO })),
    [selected],
  );
  const { ticks, isLoading: ticksLoading } = usePoolsLiquidity(selectedPoolIds, chainId);

  // Name is optional (blank ⇒ contract default) but, if given, must fit bytes32.
  const nameTooLong = nameByteLength(name) > MAX_NAME_BYTES;

  // Manual pool entry (works on any chain, no discovery source needed). PoolKey requires
  // currency0 < currency1; dedupe by key and cap at MAX_POOLS.
  function addManualPool(c0: string, c1: string, fee: number, tickSpacing: number) {
    const [a, b] = c0.toLowerCase() < c1.toLowerCase() ? [c0, c1] : [c1, c0];
    const cand: PoolCandidate = { currency0: a as Address, currency1: b as Address, fee, tickSpacing, hooks: ZERO };
    setManualPools((prev) =>
      prev.length >= MAX_POOLS || prev.some((p) => poolKey(p) === poolKey(cand)) ? prev : [...prev, cand],
    );
  }
  const removeManualPool = (k: string) => setManualPools((prev) => prev.filter((p) => poolKey(p) !== k));

  function deploy() {
    if (!address || count === 0 || nameTooLong) return;
    const pools: PoolConfig[] = selected.map((c) => {
      const key = { currency0: c.currency0, currency1: c.currency1, fee: c.fee, tickSpacing: c.tickSpacing, hooks: ZERO };
      const t = ticks[poolIdOf(key).toLowerCase()];
      // Center on the live tick when known; fall back to the decimal-aware default otherwise.
      const range = t !== undefined ? rangeAroundTick(c.tickSpacing, t) : defaultTickRange(c.tickSpacing, c.decimals0, c.decimals1);
      return { key, ...range };
    });
    create({ owner: address, name: encodeManagerName(name), pools });
  }

  return (
    <Modal open={open} onClose={onClose}>
      {/* header */}
      <div className="flex items-center justify-between border-b border-line px-6 py-4">
        <h2 className="font-display text-[17px] font-semibold">Create manager</h2>
        <button onClick={onClose} className="text-[20px] text-tx3 hover:text-tx" aria-label="Close">×</button>
      </div>

      {step < 4 && (
        <div className="flex items-center gap-2.5 px-6 pt-4">
          {[
            { n: 1, label: "Setup" },
            { n: 2, label: "Pools" },
            { n: 3, label: "Review" },
          ].map((st, i) => (
            <Fragment key={st.n}>
              <div className="flex items-center gap-2">
                <span
                  className={`flex h-6 w-6 items-center justify-center rounded-full text-[12px] font-bold ${
                    step >= st.n ? "bg-accent text-[#03110C]" : "border border-line2 bg-s2 text-tx3"
                  }`}
                >
                  {st.n}
                </span>
                <span className={`text-[12.5px] font-semibold ${step >= st.n ? "text-tx" : "text-tx3"}`}>{st.label}</span>
              </div>
              {i < 2 && <span className={`h-px flex-1 ${step > st.n ? "bg-accent" : "bg-line2"}`} />}
            </Fragment>
          ))}
        </div>
      )}

      <div className="space-y-4 p-6">
        {step === 1 && (
          <>
            <Field label="Manager name">
              <input
                className={`w-full rounded-[11px] border bg-bg px-3 py-2.5 text-[14px] outline-none placeholder:text-tx3 ${
                  nameTooLong ? "border-danger" : "border-line2"
                }`}
                placeholder="My stable vault"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <div className={`text-[11.5px] ${nameTooLong ? "text-danger" : "text-tx3"}`}>
                {nameTooLong
                  ? `Too long — max ${MAX_NAME_BYTES} bytes (${nameByteLength(name)}).`
                  : "Optional · stored on-chain · leave blank for the default name."}
              </div>
            </Field>
            <Field label="Network">
              <div className="flex items-center justify-between rounded-[11px] border border-line bg-s2 px-3 py-2.5 text-[13.5px]">
                <span>{CHAIN_BY_ID[chainId]?.name ?? chainShort(chainId)}</span>
                <span className="text-[11.5px] text-tx3">From your wallet</span>
              </div>
            </Field>
            <div className="flex justify-end pt-1">
              <button className="btn-accent" disabled={nameTooLong} onClick={() => setStep(2)}>Continue</button>
            </div>
          </>
        )}

        {step === 2 && (
          <>
            <div className="flex rounded-[11px] border border-line2 bg-bg p-1 text-[12.5px] font-semibold">
              {(["presets", "select", "manual"] as Mode[]).map((md) => {
                const soon = comingSoon && md !== "manual"; // discovery-backed modes; Manual always works
                return (
                  <button
                    key={md}
                    disabled={soon}
                    onClick={() => !soon && setMode(md)}
                    className={`flex-1 rounded-[8px] px-3 py-1.5 leading-tight transition ${
                      mode === md ? "bg-s3 text-tx" : "text-tx3 hover:text-tx"
                    } ${soon ? "cursor-not-allowed opacity-60 hover:text-tx3" : ""}`}
                  >
                    {md === "presets" ? "Presets" : md === "select" ? "Select pools" : "Manual"}
                    {soon && <span className="block text-[9px] font-medium text-tx3">Coming soon</span>}
                  </button>
                );
              })}
            </div>

            {mode === "manual" ? (
              <ManualPoolEntry pools={manualPools} onAdd={addManualPool} onRemove={removeManualPool} />
            ) : !discovery.hasSource ? (
              <Notice tone="warn">
                Pool discovery is coming soon on {CHAIN_BY_ID[chainId]?.name ?? "this network"}. Use the
                Manual tab to add a pool by its tokens &amp; fee.
              </Notice>
            ) : mode === "presets" ? (
              <div className="space-y-2">
                {PRESETS.map((p) => {
                  const apr = presetAprPct(candidates.slice(0, p.n));
                  return (
                    <button
                      key={p.key}
                      onClick={() => setPreset(p.key)}
                      className={`flex w-full items-center justify-between rounded-[12px] border px-4 py-3 text-left transition ${
                        preset === p.key ? "border-accent-line bg-accent-soft" : "border-line bg-bg hover:border-line2"
                      }`}
                    >
                      <div>
                        <div className="text-[14px] font-semibold">{p.label}</div>
                        <div className="text-[11.5px] text-tx3">
                          {Math.min(p.n, candidates.length)} pools · {apr != null ? `${apr.toFixed(2)}% APR` : "— APR"}
                        </div>
                      </div>
                      <span className={`text-[13px] ${preset === p.key ? "text-accent" : "text-transparent"}`}>●</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="max-h-[260px] space-y-1.5 overflow-y-auto">
                {discovery.isLoading ? (
                  <Notice>Discovering pools…</Notice>
                ) : discovery.isError ? (
                  <Notice tone="danger">{friendlyError(discovery.error)}</Notice>
                ) : candidates.length === 0 ? (
                  <Notice>No pools found — use the Manual tab to add one.</Notice>
                ) : (
                  candidates.map((c) => {
                    const k = poolKey(c);
                    const on = picked.has(k);
                    return (
                      <button
                        key={k}
                        onClick={() => setPicked((s) => { const n = new Set(s); on ? n.delete(k) : n.add(k); return n; })}
                        className={`flex w-full items-center gap-3 rounded-[11px] border px-3 py-2.5 text-left transition ${
                          on ? "border-accent-line bg-accent-soft" : "border-line bg-bg hover:border-line2"
                        }`}
                      >
                        <TokenGlyphStack tokens={[{ address: c.currency0, symbol: c.symbol0 ?? "?" }, { address: c.currency1, symbol: c.symbol1 ?? "?" }]} chainId={chainId} size={22} />
                        <span className="font-display text-[13px] font-semibold">{c.symbol0}/{c.symbol1}</span>
                        <span className="num text-[11px] text-tx3">{fmtFeePct(c.fee)}</span>
                        <span className="num text-[11px] text-accent">{c.aprPct != null ? `${c.aprPct.toFixed(2)}% APR` : "— APR"}</span>
                        <span className={`ml-auto text-[13px] ${on ? "text-accent" : "text-tx3"}`}>{on ? "✓" : "+"}</span>
                      </button>
                    );
                  })
                )}
              </div>
            )}

            {error && <Notice tone="danger">{friendlyError(error)}</Notice>}
            <div className="flex justify-between pt-1">
              <button className="btn-secondary" onClick={() => setStep(1)}>Back</button>
              <button className="btn-accent" disabled={count === 0} onClick={() => setStep(3)}>Review ({count} selected)</button>
            </div>
          </>
        )}

        {step === 3 && (
          <>
            <div className="space-y-2.5 rounded-[12px] border border-line bg-bg p-4 text-[13.5px]">
              <Row k="Name" v={name || "—"} />
              <Row k="Network" v={CHAIN_BY_ID[chainId]?.name ?? chainShort(chainId)} />
              <Row k="Pools" v={String(count)} />
              <Row k="Deploy cost" v="~ gas only" />
            </div>
            {error && <Notice tone="danger">{friendlyError(error)}</Notice>}
            <div className="flex justify-between pt-1">
              <button className="btn-secondary" onClick={() => setStep(2)}>Back</button>
              <button
                className="btn-accent"
                disabled={isPending || isConfirming || count === 0 || nameTooLong || ticksLoading}
                onClick={deploy}
              >
                {isPending
                  ? "Confirm in wallet…"
                  : isConfirming
                    ? "Deploying…"
                    : ticksLoading
                      ? "Reading pool prices…"
                      : "Deploy manager"}
              </button>
            </div>
          </>
        )}

        {step === 4 && (
          <div className="flex flex-col items-center gap-3 py-4 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-full border border-accent-line bg-accent-soft text-accent">
              <CheckIcon size={30} />
            </div>
            <div className="font-display text-[18px] font-semibold">Manager deployed</div>
            <button
              className="btn-accent mt-1"
              onClick={() => { onClose(); router.push(`/manager/${chainId}/${createdAddress}`); }}
            >
              Open manager
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label className="text-[12.5px] font-semibold text-tx2">{label}</label>
      {children}
    </div>
  );
}
function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-tx3">{k}</span>
      <span className="font-semibold text-tx">{v}</span>
    </div>
  );
}

// Manual pool entry — add a hookless stable pool by its PoolKey fields. Works on any chain (no
// discovery source needed), so it's the create path on networks without pool discovery and a
// complement to Presets/Select elsewhere.
function ManualPoolEntry({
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
            <div key={poolKey(p)} className="flex items-center gap-2 rounded-[11px] border border-line bg-bg px-3 py-2 text-[12.5px]">
              <span className="num">{shortAddr(p.currency0, 6, 4)} / {shortAddr(p.currency1, 6, 4)}</span>
              <span className="num text-tx3">{fmtFeePct(p.fee)} · sp {p.tickSpacing}</span>
              <button className="ml-auto text-[16px] text-tx3 hover:text-danger" aria-label="Remove" onClick={() => onRemove(poolKey(p))}>×</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
