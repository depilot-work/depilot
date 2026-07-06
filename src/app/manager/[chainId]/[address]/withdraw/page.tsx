"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { decodeEventLog, erc20Abi, formatUnits, getAddress, isAddress, parseUnits, type Address, type Hex } from "viem";
import { useAccount, usePublicClient } from "wagmi";
import { isChainDeployed } from "@/lib/contracts";
import { useManagerInfo } from "@/hooks/useManagerInfo";
import { usePortfolio } from "@/hooks/usePortfolio";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { useWithdraw } from "@/hooks/useWithdraw";
import { useWithdrawIdle } from "@/hooks/useWithdrawIdle";
import { useMode } from "@/mode/ModeProvider";
import { useToast } from "@/components/ui/Toast";
import { ManagerNav } from "@/components/ManagerNav";
import { OptimizeChip } from "@/components/ai/OptimizeChip";
import { Notice } from "@/components/ui/Notice";
import { planWithdrawPositions, planCloseAll, otherToStable, haircutOther, WITHDRAW_HAIRCUT_BPS, type WithdrawToParams } from "@/lib/planner/withdraw";
import { fmtAmount, shortAddr } from "@/lib/format";
import { track } from "@/lib/analytics";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { PageLoading } from "@/components/ui/Loading";
import { friendlyError } from "@/lib/errors";
import type { PositionView } from "@/lib/types";

type Dest = "wallet" | "manager" | "custom";
type Flow = { token: Address; value: bigint };
// A sequenced withdrawal step (mixed flows run idle via the escape hatch + positions via withdrawTo).
type Step =
  | { kind: "idle"; items: { stable: Address; amount: bigint }[]; recipient: Address }
  | { kind: "positions"; params: WithdrawToParams };

// useSearchParams (below, for the ?stable/?amount prefill) must sit inside a Suspense boundary.
export default function WithdrawPage(props: { params: { chainId: string; address: string } }) {
  return (
    <Suspense fallback={<PageLoading lines={3} />}>
      <WithdrawInner {...props} />
    </Suspense>
  );
}

function WithdrawInner({ params }: { params: { chainId: string; address: string } }) {
  const router = useRouter();
  const chainId = Number(params.chainId);
  const manager = params.address as Address;
  const base = `/manager/${chainId}/${manager}`;
  const { address: owner } = useAccount();
  const { mode } = useMode();
  const advanced = mode === "advanced";
  const toast = useToast();
  const search = useSearchParams();

  const { data: info } = useManagerInfo(manager, chainId);
  const { data: positions } = usePortfolio(manager, chainId);
  const stables = info?.managedStables;
  const allPositions = useMemo(() => positions ?? [], [positions]);

  const currencies = useMemo(() => {
    const set = new Set<string>();
    stables?.forEach((c) => set.add(c.toLowerCase()));
    allPositions.forEach((p) => {
      set.add(p.key.currency0.toLowerCase());
      set.add(p.key.currency1.toLowerCase());
    });
    return [...set] as Address[];
  }, [stables, allPositions]);
  const { get: meta } = useTokenMetas(currencies, chainId);
  const dec = (a: Address) => meta(a).decimals;

  const [requested, setRequested] = useState<Address | undefined>();
  const [amount, setAmount] = useState("");
  const [dest, setDest] = useState<Dest>("wallet");
  const [custom, setCustom] = useState("");
  const [idleFirst, setIdleFirst] = useState(true);
  // Advanced source selection (default: idle + all positions).
  const [idleSource, setIdleSource] = useState(true);
  const [deselected, setDeselected] = useState<Set<string>>(new Set());

  const idleHook = useWithdrawIdle(manager, chainId);
  const posHook = useWithdraw(manager, chainId);
  const client = usePublicClient();

  // Sequenced execution: run steps one tx at a time.
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [stepIdx, setStepIdx] = useState(0);
  const hashesRef = useRef<Hex[]>([]);
  // Analytics context for the withdraw event, fired once the whole sequence completes.
  const evtRef = useRef<{ kind: "idle" | "positions" | "all"; usd?: number } | null>(null);
  // Post-tx breakdown (decoded from the executed transactions' Transfer events).
  const [result, setResult] = useState<{ toRecipient: Flow[]; toManager: Flow[] } | null>(null);

  function fireStep(s: Step) {
    if (s.kind === "idle") idleHook.withdrawIdleBatch(s.items, s.recipient);
    else if (s.params) posHook.withdraw(s.params);
  }
  function startSteps(s: Step[]) {
    if (!s.length) return;
    setSteps(s);
    setStepIdx(0);
    fireStep(s[0]);
  }
  function advance() {
    if (!steps) return;
    const next = stepIdx + 1;
    if (next < steps.length) {
      setStepIdx(next);
      fireStep(steps[next]);
    } else {
      toast("Withdrawal complete");
      if (evtRef.current) {
        track("withdraw", { chain_id: chainId, kind: evtRef.current.kind, usd_total: evtRef.current.usd });
        evtRef.current = null;
      }
      setSteps(null);
      const hs = hashesRef.current;
      hashesRef.current = [];
      void buildResult(hs); // decode the executed txs → post-tx breakdown
    }
  }
  useOnConfirmed(idleHook.isConfirmed, () => {
    if (steps && steps[stepIdx]?.kind === "idle") {
      if (idleHook.hash) hashesRef.current.push(idleHook.hash);
      advance();
    }
  });
  useOnConfirmed(posHook.isConfirmed, () => {
    if (steps && steps[stepIdx]?.kind === "positions") {
      if (posHook.hash) hashesRef.current.push(posHook.hash);
      advance();
    }
  });
  // A rejected/failed write never confirms, so the step machine would stay "busy" and lock the button.
  // Abort the sequence on error so the form re-enables (the friendly error is still shown).
  useEffect(() => {
    if ((idleHook.error || posHook.error) && steps) {
      setSteps(null);
      hashesRef.current = [];
    }
  }, [idleHook.error, posHook.error]); // eslint-disable-line react-hooks/exhaustive-deps

  // Decode the executed transactions' ERC20 Transfer events into recipient/manager flows.
  async function buildResult(hashes: Hex[]) {
    if (!client || hashes.length === 0) return;
    const recip = recipient && isAddress(recipient) ? getAddress(recipient) : undefined;
    const mgr = getAddress(manager);
    const rcp: Record<string, bigint> = {};
    const mng: Record<string, bigint> = {};
    for (const h of hashes) {
      try {
        const r = await client.getTransactionReceipt({ hash: h });
        for (const l of r.logs) {
          try {
            const ev = decodeEventLog({ abi: erc20Abi, data: l.data, topics: l.topics });
            if (ev.eventName !== "Transfer") continue;
            const to = getAddress(ev.args.to as Address);
            const tok = getAddress(l.address);
            if (recip && to === recip) rcp[tok] = (rcp[tok] ?? 0n) + (ev.args.value as bigint);
            else if (to === mgr) mng[tok] = (mng[tok] ?? 0n) + (ev.args.value as bigint);
          } catch {
            /* non-Transfer log */
          }
        }
      } catch {
        /* receipt fetch failed */
      }
    }
    const toFlows = (m: Record<string, bigint>): Flow[] =>
      Object.entries(m).map(([token, value]) => ({ token: token as Address, value }));
    setResult({ toRecipient: toFlows(rcp), toManager: toFlows(mng) });
  }

  useEffect(() => {
    const qsStable = search.get("stable");
    const qsAmount = search.get("amount");
    if (qsStable && isAddress(qsStable)) setRequested(qsStable as Address);
    if (qsAmount) setAmount(qsAmount);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!requested && stables?.length) setRequested(stables[0]);
  }, [stables, requested]);

  const recipient: string = dest === "wallet" ? owner ?? "" : dest === "manager" ? manager : custom;
  const recipientValid = isAddress(recipient);
  const m = requested ? meta(requested) : undefined;
  const parsed = amount && m ? safe(() => parseUnits(amount, m.decimals)) : undefined;

  const candidates = allPositions.filter(
    (p) =>
      p.liquidity > 0n &&
      requested &&
      (p.key.currency0.toLowerCase() === requested.toLowerCase() || p.key.currency1.toLowerCase() === requested.toLowerCase()),
  );
  // Effective sources: in Advanced the user toggles idle + which positions; Base uses idle-first + all.
  const effPositions = advanced ? candidates.filter((p) => !deselected.has(p.salt.toLowerCase())) : candidates;
  const useIdle = advanced ? idleSource : idleFirst;

  const idleReq =
    requested && stables
      ? info?.idleBalances[stables.findIndex((s) => s.toLowerCase() === requested.toLowerCase())] ?? 0n
      : 0n;

  const positionsValueS = useMemo(() => valueInRequested(effPositions, requested), [effPositions, requested]); // eslint-disable-line react-hooks/exhaustive-deps

  // All hooks are above this point — early-return only after them (rules-of-hooks).
  if (!isChainDeployed(chainId)) {
    return (
      <div className="space-y-5">
        <Back />
        <Notice tone="warn" title="StableLP isn't on this network">Switch to a supported chain.</Notice>
      </div>
    );
  }

  const available = (useIdle ? idleReq : 0n) + positionsValueS;

  const idleUse = parsed ? (useIdle ? (parsed < idleReq ? parsed : idleReq) : 0n) : 0n;
  const positionAmount = parsed ? parsed - idleUse : 0n;
  const planPos =
    positionAmount > 0n && requested && recipientValid
      ? planWithdrawPositions({ positions: effPositions, requestedStable: requested, amount: positionAmount, recipient: recipient as Address, dec })
      : undefined;

  const busy = steps !== null || idleHook.isPending || idleHook.isConfirming || posHook.isPending || posHook.isConfirming;
  const planError = positionAmount > 0n ? planPos?.error : undefined;
  // Recipient == the manager itself ⇒ idle is already there, so the idle transfer is a wasteful no-op; skip it.
  const sameAsManager = recipientValid && recipient.toLowerCase() === manager.toLowerCase();
  const idleStep = idleUse > 0n && !sameAsManager;
  const submittable =
    !!parsed && parsed > 0n && recipientValid && !busy && !planError && (idleStep || !!planPos?.params) && parsed <= available;

  function execute() {
    if (!requested || !parsed) return;
    const s: Step[] = [];
    if (idleStep) s.push({ kind: "idle", items: [{ stable: requested, amount: idleUse }], recipient: recipient as Address });
    if (positionAmount > 0n && planPos?.params) s.push({ kind: "positions", params: planPos.params });
    evtRef.current = { kind: positionAmount > 0n ? "positions" : "idle", usd: Number(amount) || undefined };
    startSteps(s);
  }

  // Everything the manager can send out: any open position OR any non-zero idle balance.
  const hasIdle = (info?.idleBalances ?? []).some((b) => b > 0n);
  const hasAnything = allPositions.length > 0 || hasIdle;

  // Withdraw all: close every position (deliver requested-side) then sweep all idle (incl. freed
  // sides). With no positions it collapses to a single idle sweep — every managed stable in one tx.
  function executeAll() {
    if (!recipientValid || !hasAnything) return;
    const recip = recipient as Address;
    evtRef.current = { kind: "all" };

    if (allPositions.length === 0) {
      // Idle-only manager: sweep every managed stable's current idle balance in one batch tx.
      const sweep = (stables ?? []).map((s, i) => ({ stable: s, amount: info?.idleBalances[i] ?? 0n }));
      startSteps([{ kind: "idle", items: sweep, recipient: recip }]);
      return;
    }

    if (!requested) return;
    const close = planCloseAll({ positions: allPositions, requestedStable: requested, recipient: recip });
    if (!close.params) return;
    const sweep = (stables ?? []).map((s, i) => {
      const sideSum = sumSide(allPositions, s);
      const cur = info?.idleBalances[i] ?? 0n;
      const delivered = s.toLowerCase() === requested.toLowerCase() ? close.params!.amount : 0n;
      // current idle + freed position side − delivered (safe lower bound; fee dust stays behind)
      const amt = cur + sideSum - delivered;
      return { stable: s, amount: amt > 0n ? amt : 0n };
    });
    startSteps([{ kind: "positions", params: close.params }, { kind: "idle", items: sweep, recipient: recip }]);
  }

  const destLabel = dest === "wallet" ? "my wallet" : dest === "manager" ? "Manager" : shortAddr(recipient || "0x", 6, 4);
  const positionsCount = planPos?.params?.pulls.length ?? 0;
  // Upper bound on the over-delivery that settles back to the manager: the haircut applied to the
  // swapped (other-side ≈ half) portion. Most is consumed by the actual swap loss, so real dust is less.
  const previewDust = ((positionAmount / 2n) * BigInt(WITHDRAW_HAIRCUT_BPS)) / 10000n;
  const showPreview = !!parsed && parsed > 0n && parsed <= available && !planError && (idleUse > 0n || !!planPos?.params);
  const err = idleHook.error ?? posHook.error;
  const phaseKind = steps?.[stepIdx]?.kind;
  const ctaLabel = busy
    ? phaseKind === "idle"
      ? "Withdrawing idle…"
      : phaseKind === "positions"
        ? "Unwinding positions…"
        : "Confirm in wallet…"
    : `Withdraw to ${destLabel}`;

  return (
    <div className="space-y-6">
      <Back />
      <ManagerNav base={base} />

      <div className="mx-auto max-w-[560px] space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 className="font-display text-[20px] font-semibold">Withdraw</h1>
            <p className="mt-1 text-[13px] text-tx2">
              Send funds to any address. Idle is sent directly; positions are unwound and the other side is
              swapped into your chosen stable.
            </p>
          </div>
          <OptimizeChip context="withdraw" className="shrink-0" />
        </div>

        {!owner ? (
          <Notice title="Connect a wallet">Connect a wallet to withdraw.</Notice>
        ) : result ? (
          <ResultPanel result={result} meta={meta} onDone={() => { setResult(null); router.push(base); }} />
        ) : (
          <div className="card space-y-4 p-5">
            {/* Destination */}
            <div>
              <label className="mb-2 block text-[12.5px] font-semibold text-tx2">Destination</label>
              <div className="flex flex-wrap gap-2">
                <DestCard label="My wallet" sub={shortAddr(owner)} active={dest === "wallet"} onClick={() => setDest("wallet")} />
                <DestCard label="Manager" sub={shortAddr(manager)} active={dest === "manager"} onClick={() => setDest("manager")} />
                <DestCard label="Custom address" sub="0x…" active={dest === "custom"} onClick={() => setDest("custom")} />
              </div>
              {dest === "custom" && (
                <input
                  className="num mt-2 w-full rounded-[11px] border border-line2 bg-bg px-3 py-2.5 text-[13px] outline-none placeholder:text-tx3"
                  placeholder="0x…"
                  value={custom}
                  onChange={(e) => setCustom(e.target.value)}
                />
              )}
            </div>

            <div className={`rounded-[11px] border px-3.5 py-2.5 text-[12.5px] ${recipientValid ? "border-accent-line bg-accent-soft text-accent" : "border-line2 bg-bg text-tx3"}`}>
              Funds go to <span className="num">{recipientValid ? shortAddr(recipient, 8, 6) : "—"}</span>
            </div>

            {/* Amount + token */}
            <div className="rounded-[12px] border border-line2 bg-bg p-3.5">
              <div className="mb-2 flex items-center justify-between text-[11.5px] text-tx3">
                <span>Amount</span>
                {available > 0n && m && <span className="num">Available: {fmtAmount(available, m.decimals, 2)} {m.symbol}</span>}
              </div>
              <div className="flex items-center gap-2">
                <input
                  className="num min-w-0 flex-1 bg-transparent text-[22px] outline-none placeholder:text-tx3"
                  placeholder="0.00"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
                {m && available > 0n && (
                  <button className="btn px-2.5 py-1.5 text-[11px]" onClick={() => setAmount(formatUnits(available, m.decimals))}>
                    MAX
                  </button>
                )}
                <select className="btn num cursor-pointer py-1.5" value={requested ?? ""} onChange={(e) => setRequested(e.target.value as Address)}>
                  {stables?.map((c) => (
                    <option key={c} value={c}>
                      {meta(c).symbol}
                    </option>
                  ))}
                </select>
              </div>
              {m && available > 0n && (
                <div className="num mt-2 px-1 text-[11px] text-tx3">
                  idle {fmtAmount(useIdle ? idleReq : 0n, m.decimals, 2)} · in positions {fmtAmount(positionsValueS, m.decimals, 2)}
                </div>
              )}
            </div>

            {/* Source selection: Base = idle-first toggle; Advanced = explicit idle + position picker. */}
            {!advanced ? (
              <label className="flex cursor-pointer items-center gap-2 text-[12.5px] text-tx2">
                <input type="checkbox" checked={idleFirst} onChange={(e) => setIdleFirst(e.target.checked)} className="accent-accent" />
                Use idle first (then unwind positions for the rest)
              </label>
            ) : (
              <div className="space-y-2">
                <label className="block text-[12.5px] font-semibold text-tx2">Source</label>
                <SourceRow
                  label={`Idle ${m ? fmtAmount(idleReq, m.decimals, 2) : ""} ${m?.symbol ?? ""}`}
                  checked={idleSource}
                  onToggle={() => setIdleSource((v) => !v)}
                />
                {candidates.map((p) => {
                  const t0 = meta(p.key.currency0);
                  const t1 = meta(p.key.currency1);
                  const on = !deselected.has(p.salt.toLowerCase());
                  const val = m ? fmtAmount(valueInRequested([p], requested), m.decimals, 2) : "";
                  return (
                    <SourceRow
                      key={p.salt}
                      label={`${t0.symbol}/${t1.symbol} · #${shortAddr(p.salt, 5, 4)} · ${val} ${m?.symbol ?? ""}`}
                      checked={on}
                      onToggle={() =>
                        setDeselected((s) => {
                          const n = new Set(s);
                          const k = p.salt.toLowerCase();
                          on ? n.add(k) : n.delete(k);
                          return n;
                        })
                      }
                    />
                  );
                })}
              </div>
            )}

            {requested && available === 0n && m && <Notice tone="warn">No idle or open position holds {m.symbol}.</Notice>}
            {dest === "custom" && custom && !recipientValid && <Notice tone="danger">Enter a valid 0x address.</Notice>}
            {!!parsed && parsed > available && <Notice tone="danger">Amount exceeds the available balance.</Notice>}
            {planError && <Notice tone="danger">{planError}</Notice>}
            {err && <Notice tone="danger">{friendlyError(err)}</Notice>}
            {sameAsManager && idleUse > 0n && (
              <Notice>Destination is the manager itself — idle stays put; only positions are unwound to idle.</Notice>
            )}

            {/* Pre-confirm preview (from the plan) */}
            {showPreview && m && (idleStep || positionAmount > 0n) && (
              <div className="space-y-1 rounded-[11px] border border-line bg-s1 px-3.5 py-3 text-[12px] text-tx2">
                <div className="text-[11px] uppercase tracking-[.06em] text-tx3">Preview</div>
                {idleStep && <PreviewRow k="From idle (direct)" v={`${fmtAmount(idleUse, m.decimals, 4)} ${m.symbol} → ${shortAddr(recipient, 6, 4)}`} />}
                {positionAmount > 0n && (
                  <>
                    <PreviewRow k={`From positions (${positionsCount})`} v={`${fmtAmount(positionAmount, m.decimals, 4)} ${m.symbol}`} />
                    <PreviewRow k={`Swaps into ${m.symbol}`} v={`~${fmtAmount(positionAmount / 2n, m.decimals, 2)}`} />
                    <PreviewRow k="Dust → manager" v={`~${fmtAmount(previewDust, m.decimals, 4)} ${m.symbol}`} />
                  </>
                )}
                {idleStep && positionAmount > 0n && <div className="pt-1 text-[11px] text-tx3">Runs in 2 transactions.</div>}
              </div>
            )}

            <button className="btn-accent w-full" disabled={!submittable} onClick={execute}>
              {ctaLabel}
            </button>

            {/* Advanced: close everything and sweep both stables out. */}
            {advanced && (
              <div className="space-y-2 border-t border-line pt-4">
                <button
                  className="btn-secondary w-full"
                  disabled={busy || !recipientValid || !hasAnything}
                  onClick={executeAll}
                >
                  Withdraw all to {destLabel}
                </button>
                <label className="flex items-center gap-2 text-[12px] text-tx3" title="Needs a swap router / contract support — coming soon">
                  <input type="checkbox" disabled className="accent-accent" />
                  Swap all to native (coming soon)
                </label>
                <p className="text-[11px] text-tx3">
                  {allPositions.length === 0
                    ? "Sends every idle stablecoin to the destination in one transaction."
                    : "Closes every position and sends all idle + freed stablecoins to the destination (2 transactions)."}
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// Deliverable value (in requested-stable raw units) of the given positions: the requested side at $1
// par + the other side converted at the live pool price (otherToStable) then discounted by the withdraw
// haircut. Mirrors planWithdrawPositions' valuation so Available / MAX reflect what can truly be
// withdrawn (no "Available 4.42 but the tx reverts").
function valueInRequested(positions: readonly PositionView[], requested: Address | undefined): bigint {
  if (!requested) return 0n;
  const req = requested.toLowerCase();
  let v = 0n;
  for (const p of positions) {
    const sIs0 = p.key.currency0.toLowerCase() === req;
    const sAmt = sIs0 ? p.amount0 : p.amount1;
    const otherAmt = sIs0 ? p.amount1 : p.amount0;
    v += sAmt + haircutOther(otherToStable(otherAmt, p.sqrtPriceX96, sIs0));
  }
  return v;
}

// Sum of a stable's raw amount across all positions (both sides).
function sumSide(positions: readonly PositionView[], stable: Address): bigint {
  const s = stable.toLowerCase();
  let v = 0n;
  for (const p of positions) {
    if (p.key.currency0.toLowerCase() === s) v += p.amount0;
    if (p.key.currency1.toLowerCase() === s) v += p.amount1;
  }
  return v;
}

function PreviewRow({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-tx3">{k}</span>
      <span className="num text-tx2">{v}</span>
    </div>
  );
}

// Post-tx breakdown: actual ERC20 flows decoded from the executed transactions' Transfer events.
function ResultPanel({
  result,
  meta,
  onDone,
}: {
  result: { toRecipient: Flow[]; toManager: Flow[] };
  meta: (a: Address) => { symbol: string; decimals: number };
  onDone: () => void;
}) {
  const line = (f: Flow) => `${fmtAmount(f.value, meta(f.token).decimals, 4)} ${meta(f.token).symbol}`;
  return (
    <div className="card space-y-4 p-5">
      <div className="flex items-center gap-2">
        <span className="dot-live" />
        <h2 className="font-display text-[16px] font-semibold">Withdrawal complete</h2>
      </div>
      <div className="space-y-2 rounded-[12px] border border-line2 bg-bg p-3.5">
        <div className="text-[11px] uppercase tracking-[.06em] text-tx3">Sent to recipient</div>
        {result.toRecipient.length ? (
          result.toRecipient.map((f) => (
            <div key={f.token} className="num text-[13.5px] font-semibold text-accent">{line(f)}</div>
          ))
        ) : (
          <div className="text-[12px] text-tx3">—</div>
        )}
        {result.toManager.length > 0 && (
          <>
            <div className="mt-2 text-[11px] uppercase tracking-[.06em] text-tx3">Dust returned to manager</div>
            {result.toManager.map((f) => (
              <div key={f.token} className="num text-[12px] text-tx2">{line(f)}</div>
            ))}
          </>
        )}
      </div>
      <button className="btn-accent w-full" onClick={onDone}>
        Back to manager
      </button>
    </div>
  );
}

function SourceRow({ label, checked, onToggle }: { label: string; checked: boolean; onToggle: () => void }) {
  return (
    <label className="num flex cursor-pointer items-center gap-2 rounded-[10px] border border-line bg-bg px-3 py-2 text-[12px] text-tx2">
      <input type="checkbox" checked={checked} onChange={onToggle} className="accent-accent" />
      {label}
    </label>
  );
}

function DestCard({ label, sub, active, onClick }: { label: string; sub: string; active: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={`flex min-w-[150px] flex-1 items-center gap-2.5 rounded-[12px] border px-3 py-2.5 text-left transition ${
        active ? "border-accent-line bg-accent-soft" : "border-line bg-bg hover:border-line2"
      }`}
    >
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] font-semibold text-tx">{label}</div>
        <div className="num truncate text-[10.5px] text-tx3">{sub}</div>
      </div>
      <span className={`text-[12px] font-bold ${active ? "text-accent" : "text-transparent"}`}>✓</span>
    </button>
  );
}

function Back() {
  return (
    <Link href="/" className="text-[12.5px] text-tx2 hover:text-tx">
      ← all managers
    </Link>
  );
}

function safe<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}
