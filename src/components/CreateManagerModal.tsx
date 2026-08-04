"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useAccount } from "wagmi";
import { encodeFunctionData, type Address, type Hex } from "viem";
import { usePoolDiscovery } from "@/hooks/usePoolDiscovery";
import { usePoolsLiquidity } from "@/hooks/usePoolsLiquidity";
import { useTokenList } from "@/hooks/useTokenList";
import { useCreateManagerBase } from "@/hooks/useCreateManagerBase";
import { deploymentAddresses, isVolatileCapable } from "@/lib/contracts";
import { StableLPManagerAbi, VolatileLPManagerAbi } from "@abi/index";
import { defaultTickRange, rangeAroundTick, MAX_POOLS, poolCandidateKey, type PoolCandidate } from "@/lib/data/pools";
import { ManualPoolEntry } from "@/components/manager/ManualPoolEntry";
import { NoPoolsFound } from "@/components/manager/NoPoolsFound";
import { poolIdOf } from "@/lib/planner/allocate";
import { track } from "@/lib/analytics";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { Modal } from "@/components/ui/Modal";
import { TokenGlyphStack } from "@/components/ui/TokenGlyph";
import { CheckIcon } from "@/components/ui/Icon";
import { Notice } from "@/components/ui/Notice";
import { InfoHint } from "@/components/ui/InfoHint";
import { chainShort } from "@config/chainMeta";
import { CHAIN_BY_ID } from "@config/chains";
import { friendlyError } from "@/lib/errors";
import { RevertNotice } from "@/components/ui/RevertNotice";
import { fmtAprWindow, fmtFeePct, fmtUsd } from "@/lib/format";
import { encodeManagerName, nameByteLength, MAX_NAME_BYTES } from "@/lib/name";
import { isValidPoolConfig, isValidPoolKey, type PoolConfig, type PoolKey } from "@/lib/types";

const ZERO: Address = "0x0000000000000000000000000000000000000000";
// Presets are parked: the cards stay visible as a roadmap but select nothing. They used to be a
// blind "top-N of whatever discovery returned", which on a thin or momentarily empty chain read as
// three identical (or three empty) rows with no way to tell curation from a failed fetch.
const PRESETS = [
  { key: "conservative", label: "Conservative", blurb: "One deep, low-fee pool" },
  { key: "balanced", label: "Balanced", blurb: "A pair of complementary pools" },
  { key: "aggressive", label: "Aggressive", blurb: "Several pools, higher fee tiers" },
] as const;
type Mode = "presets" | "select" | "manual";

export function CreateManagerModal({ open, chainId, onClose }: { open: boolean; chainId: number; onClose: () => void }) {
  const router = useRouter();
  const { address } = useAccount();
  // Product fork (Step 1): Stable (stable pairs, one fixed range per pool) vs Volatile (any V4 pair,
  // per-allocation ranges, many positions per pool). Volatile is gated on the chain having a volatileImpl.
  const [product, setProduct] = useState<"stable" | "volatile">("stable");
  const isStable = product === "stable";
  const volCapable = isVolatileCapable(chainId);
  // Stable → discovered stable pools; Volatile → top-TVL V4 pools (the Uniswap Explore source).
  const discovery = usePoolDiscovery(chainId, isStable);
  // No discovery source at all on this chain (testnets — the mainnets are covered by the explore
  // gateway even where no subgraph is served): Select-pools is "coming soon" and only Manual works.
  const comingSoon = !discovery.hasSource;
  const candidates = useMemo(() => discovery.data ?? [], [discovery.data]);
  const { tokens } = useTokenList(chainId); // Manual tab symbol search

  const [step, setStep] = useState(1);
  const [name, setName] = useState("");
  const [mode, setMode] = useState<Mode>("select");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [manualPools, setManualPools] = useState<PoolCandidate[]>([]);

  // Declared before the create hook / confirm callback so the reference is not a forward one.
  const selected: PoolCandidate[] = useMemo(() => {
    if (mode === "manual") return manualPools;
    if (mode === "presets") return []; // parked — a preset picks no pools
    return candidates.filter((c) => picked.has(poolCandidateKey(c)));
  }, [mode, picked, manualPools, candidates]);

  const count = selected.length;

  // Live tick per selected pool → range centered on the price (handles cross-decimal / depeg).
  const selectedPoolIds = useMemo(
    () => selected.map((c) => poolIdOf({ currency0: c.currency0, currency1: c.currency1, fee: c.fee, tickSpacing: c.tickSpacing, hooks: ZERO })),
    [selected],
  );
  const { ticks, isLoading: ticksLoading } = usePoolsLiquidity(selectedPoolIds, chainId);

  // Name is optional (blank ⇒ contract default) but, if given, must fit bytes32.
  const nameTooLong = nameByteLength(name) > MAX_NAME_BYTES;

  // Stable: StablePoolInit[] with each range centered on the live tick (fallback: decimal-aware default).
  const pools: PoolConfig[] = useMemo(
    () =>
      selected.map((c) => {
        const key = { currency0: c.currency0, currency1: c.currency1, fee: c.fee, tickSpacing: c.tickSpacing, hooks: ZERO };
        const t = ticks[poolIdOf(key).toLowerCase()];
        const range = t !== undefined ? rangeAroundTick(c.tickSpacing, t) : defaultTickRange(c.tickSpacing, c.decimals0, c.decimals1);
        return { key, ...range };
      }),
    [selected, ticks],
  );
  // Volatile: pool KEYS only (ranges are chosen per allocate call, not at creation).
  const poolKeys: PoolKey[] = useMemo(
    () => selected.map((c) => ({ currency0: c.currency0, currency1: c.currency1, fee: c.fee, tickSpacing: c.tickSpacing, hooks: ZERO })),
    [selected],
  );

  // Universal-factory create, product-aware: pick impl + encode the product's initialize. The CREATE2
  // salt binds keccak256(initData), so name + selection feed the hook reactively (prediction stays live).
  const impl = isStable ? deploymentAddresses(chainId).impl : deploymentAddresses(chainId).volatileImpl;
  const descriptor = deploymentAddresses(chainId).descriptor ?? ZERO;
  // A pool whose numbers cannot be encoded (unresolved tickSpacing from discovery, and therefore a
  // degenerate range) must never reach encodeFunctionData — it would throw mid-render.
  const poolsEncodable = isStable ? pools.every(isValidPoolConfig) : poolKeys.every(isValidPoolKey);
  const initData = useMemo<Hex | undefined>(() => {
    if (!address || count === 0 || nameTooLong || !poolsEncodable) return undefined;
    const nm = encodeManagerName(name);
    return isStable
      ? encodeFunctionData({ abi: StableLPManagerAbi, functionName: "initialize", args: [{ owner: address, name: nm, descriptor, pools }] })
      : encodeFunctionData({ abi: VolatileLPManagerAbi, functionName: "initialize", args: [{ owner: address, name: nm, descriptor, pools: poolKeys }] });
  }, [isStable, address, name, nameTooLong, count, pools, poolKeys, descriptor, poolsEncodable]);

  const { create, isPending, isConfirming, isConfirmed, createdAddress, error, reverted, reset } = useCreateManagerBase({
    impl,
    owner: address,
    chainId,
    initData,
  });

  // reset when (re)opened; chains without discovery open straight into the Manual tab
  useEffect(() => {
    if (open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- resetting the wizard when the modal reopens is the effect's purpose
      setStep(1);
      setName("");
      setProduct("stable");
      setMode(comingSoon ? "manual" : "select");
      setPicked(new Set());
      setManualPools([]);
      reset();
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useOnConfirmed(isConfirmed && !!createdAddress, () => {
    track("create_manager", { chain_id: chainId, pool_count: selected.length, manager: createdAddress });
    setStep(4);
  });

  // Manual pool entry builds a full PoolCandidate (currency0 < currency1 already sorted by the picker);
  // dedupe by key and cap at MAX_POOLS.
  function addManualPool(cand: PoolCandidate) {
    setManualPools((prev) =>
      prev.length >= MAX_POOLS || prev.some((p) => poolCandidateKey(p) === poolCandidateKey(cand)) ? prev : [...prev, cand],
    );
  }
  const removeManualPool = (k: string) => setManualPools((prev) => prev.filter((p) => poolCandidateKey(p) !== k));

  function deploy() {
    if (!address || count === 0 || nameTooLong || !poolsEncodable) return;
    create();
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
            <Field label="Manager type">
              <div className="flex rounded-[11px] border border-line2 bg-bg p-1 text-[12.5px] font-semibold">
                {(["stable", "volatile"] as const).map((pr) => {
                  const disabled = pr === "volatile" && !volCapable;
                  return (
                    <button
                      key={pr}
                      disabled={disabled}
                      onClick={() => !disabled && setProduct(pr)}
                      className={`flex-1 rounded-[8px] px-3 py-1.5 leading-tight transition ${
                        product === pr ? "bg-s3 text-tx" : "text-tx3 hover:text-tx"
                      } ${disabled ? "cursor-not-allowed opacity-60 hover:text-tx3" : ""}`}
                    >
                      {pr === "stable" ? "Stable" : "Volatile"}
                      {disabled && <span className="block text-[9px] font-medium text-tx3">Not on this chain</span>}
                    </button>
                  );
                })}
              </div>
              <div className="text-[11.5px] text-tx3">
                {isStable
                  ? "Pegged pairs (USDC/USDT…). One fixed range per pool, set now — lower-touch, steady fees."
                  : "Any V4 pair (ETH/USDC…). You pick the price range per allocation and can hold several ranges per pool — more control, more active."}
              </div>
            </Field>
            <Field label="Manager name">
              <input
                className={`w-full rounded-[11px] border bg-bg px-3 py-2.5 text-[14px] outline-none placeholder:text-tx3 ${
                  nameTooLong ? "border-danger" : "border-line2"
                }`}
                placeholder={isStable ? "My stable vault" : "My volatile vault"}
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
              <ManualPoolEntry
                pools={manualPools}
                onAdd={addManualPool}
                onRemove={removeManualPool}
                tokens={tokens}
                chainId={chainId}
                discovered={candidates}
                feeDefault={isStable ? 100 : 3000}
                spacingDefault={isStable ? 1 : 60}
              />
            ) : !discovery.hasSource ? (
              <Notice tone="warn">
                Pool discovery is coming soon on {CHAIN_BY_ID[chainId]?.name ?? "this network"}. Use the
                Manual tab to add a pool by its tokens &amp; fee.
              </Notice>
            ) : mode === "presets" ? (
              <div className="space-y-2">
                <Notice>
                  Curated presets are coming soon. Pick your pools on <b>Select pools</b>, or add one by
                  its tokens &amp; fee on <b>Manual</b>.
                </Notice>
                {PRESETS.map((p) => (
                  <div
                    key={p.key}
                    aria-disabled
                    className="flex w-full cursor-not-allowed items-center justify-between rounded-[12px] border border-line bg-bg px-4 py-3 text-left opacity-60"
                  >
                    <div>
                      <div className="text-[14px] font-semibold">{p.label}</div>
                      <div className="text-[11.5px] text-tx3">{p.blurb}</div>
                    </div>
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-tx3">Coming soon</span>
                  </div>
                ))}
              </div>
            ) : (
              <>
                {/* Above the scroll container on purpose: InfoHint's popup opens upward and would be
                    clipped by `overflow-y-auto`. It also cannot live inside a pool row — the row is
                    itself a <button>, and a nested button is invalid and swallows the row's click. */}
                <div className="mb-1.5 flex items-center gap-1 text-[11px] text-tx3">
                  <span>Fee · APR · TVL</span>
                  <InfoHint
                    label="APR"
                    text="APR is an estimate, not a promise: trailing fees divided by pool TVL, annualized. The window after each figure is how many days of fees it averages — it depends on the data source for the network, and a pool younger than the window averages fewer days. On networks served by Uniswap's explore gateway the estimate uses the fee actually charged rather than the pool's static tier, and only the last 24h is available."
                  />
                </div>
                <div className="max-h-[260px] space-y-1.5 overflow-y-auto">
                {discovery.stale && !discovery.isLoading && (
                  <Notice tone="warn">
                    Showing the last list we could fetch — Uniswap&apos;s pool data source is
                    temporarily unavailable, so a pool may be missing.
                  </Notice>
                )}
                {discovery.isLoading ? (
                  <Notice>Discovering pools…</Notice>
                ) : discovery.isError ? (
                  <Notice tone="danger">{friendlyError(discovery.error)}</Notice>
                ) : candidates.length === 0 ? (
                  <NoPoolsFound chainId={chainId} tried={discovery.tried} stableOnly={isStable} />
                ) : (
                  candidates.map((c) => {
                    const k = poolCandidateKey(c);
                    const on = picked.has(k);
                    return (
                      <button
                        key={k}
                        onClick={() =>
                          setPicked((s) => {
                            const n = new Set(s);
                            if (on) n.delete(k);
                            else n.add(k);
                            return n;
                          })
                        }
                        className={`flex w-full items-center gap-3 rounded-[11px] border px-3 py-2.5 text-left transition ${
                          on ? "border-accent-line bg-accent-soft" : "border-line bg-bg hover:border-line2"
                        }`}
                      >
                        <TokenGlyphStack tokens={[{ address: c.currency0, symbol: c.symbol0 ?? "?" }, { address: c.currency1, symbol: c.symbol1 ?? "?" }]} chainId={chainId} size={22} />
                        <span className="font-display text-[13px] font-semibold">{c.symbol0}/{c.symbol1}</span>
                        <span className="num text-[11px] text-tx3">{fmtFeePct(c.fee)}</span>
                        <span className="num text-[11px] text-accent">{fmtAprWindow(c.aprPct, c.aprWindowDays)}</span>
                        {c.tvlUsd != null && (
                          <span className="num ml-auto text-[11px] text-tx3" title="Pool TVL">
                            {fmtUsd(c.tvlUsd)}
                          </span>
                        )}
                        <span className={`text-[13px] ${c.tvlUsd == null ? "ml-auto" : ""} ${on ? "text-accent" : "text-tx3"}`}>{on ? "✓" : "+"}</span>
                      </button>
                    );
                  })
                )}
                </div>
              </>
            )}

            {error && <Notice tone="danger">{friendlyError(error)}</Notice>}
            {reverted && !error && <RevertNotice what="creating the manager" />}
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
              <Row k="Type" v={isStable ? "Stable" : "Volatile"} />
              <Row k="Network" v={CHAIN_BY_ID[chainId]?.name ?? chainShort(chainId)} />
              <Row k="Pools" v={String(count)} />
              <Row k="Deploy cost" v="~ gas only" />
            </div>
            {!poolsEncodable && (
              <Notice tone="warn">
                One of the selected pools is missing its tick spacing, so its range cannot be computed.
                Go back and pick a different pool, or add it from the Manual tab.
              </Notice>
            )}
            {error && <Notice tone="danger">{friendlyError(error)}</Notice>}
            {reverted && !error && <RevertNotice what="creating the manager" />}
            <div className="flex justify-between pt-1">
              <button className="btn-secondary" onClick={() => setStep(2)}>Back</button>
              <button
                className="btn-accent"
                disabled={
                  isPending || isConfirming || count === 0 || nameTooLong || !poolsEncodable || (isStable && ticksLoading)
                }
                onClick={deploy}
              >
                {isPending
                  ? "Confirm in wallet…"
                  : isConfirming
                    ? "Deploying…"
                    : isStable && ticksLoading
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
