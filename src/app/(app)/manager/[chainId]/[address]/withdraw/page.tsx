"use client";

import { Suspense, use, useEffect, useMemo, useState } from "react";
import { BackLink } from "@/components/BackLink";
import { useRouter, useSearchParams } from "next/navigation";
import { formatUnits, isAddress, parseUnits, type Address } from "viem";
import { useAccount } from "wagmi";

import { useManagerInfo } from "@/hooks/useManagerInfo";
import { usePortfolio } from "@/hooks/usePortfolio";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { useWithdrawFlow, type WithdrawSeqStep } from "@/hooks/useWithdrawFlow";
import { idleOf, idleView } from "@/lib/managerView";
import { useMode } from "@/mode/ModeProvider";
import { ManagerNav } from "@/components/ManagerNav";
import { RoleGate } from "@/components/manager/RoleGate";
import { OptimizeChip } from "@/components/ai/OptimizeChip";
import { Notice } from "@/components/ui/Notice";
import { ReceiptUnknownNotice } from "@/components/ui/RevertNotice";
import { PreviewRow } from "@/components/ui/DataRow";
import { WithdrawResult } from "@/components/manager/WithdrawResult";
import { SwapIdleCard } from "@/components/manager/SwapIdleCard";
import { SourceRow, DestCard } from "@/components/manager/WithdrawControls";
import { planWithdrawPositions, planCloseAll, valueInRequested, withdrawHaircutBps, WITHDRAW_HAIRCUT_BPS, WITHDRAW_DRIFT_BPS } from "@/lib/planner/withdraw";
import { fmtAmount, shortAddr } from "@/lib/format";
import { PageLoading } from "@/components/ui/Loading";
import { friendlyError } from "@/lib/errors";
import { CHAIN_BY_ID } from "@config/chains";

type Dest = "wallet" | "manager" | "custom";

// useSearchParams (below, for the ?stable/?amount prefill) must sit inside a Suspense boundary.
export default function WithdrawPage(props: { params: Promise<{ chainId: string; address: string }> }) {
  return (
    <Suspense fallback={<PageLoading lines={3} />}>
      <WithdrawInner params={props.params} />
    </Suspense>
  );
}

function WithdrawInner({ params: paramsPromise }: { params: Promise<{ chainId: string; address: string }> }) {
  const params = use(paramsPromise);
  const chainId = Number(params.chainId);
  const manager = params.address as Address;
  const base = `/manager/${chainId}/${manager}`;
  // task_248: withdrawing is `onlyOwnerNFT` — an operator cannot either. Anyone else gets a line, not a form.
  return (
    <div className="space-y-6">
      <BackLink />
      <ManagerNav base={base} chainId={chainId} manager={manager} />
      <RoleGate chainId={chainId} manager={manager} allow="owner" what="withdraw from this manager">
        <WithdrawForm chainId={chainId} manager={manager} base={base} />
      </RoleGate>
    </div>
  );
}

function WithdrawForm({ chainId, manager, base }: { chainId: number; manager: Address; base: string }) {
  const router = useRouter();
  const { address: owner } = useAccount();
  const { mode } = useMode();
  const advanced = mode === "advanced";
  const search = useSearchParams();

  const { data: info, refetch: refetchInfo } = useManagerInfo(manager, chainId);
  const { data: positions, refetch: refetchPositions } = usePortfolio(manager, chainId);
  // Idle union: managed stables + unmanaged idle (idleExtra) — so stray tokens the user sent in (e.g.
  // USDT into a USDC/ETH manager) are selectable and recoverable via the idle-withdraw escape hatch.
  const idle = useMemo(() => idleView(info), [info]);
  const stables = idle.tokens;
  // Split the idle union for the token picker: pool currencies vs. "recoverable" tokens the user sent
  // in that belong to no pool (idleExtra). Both withdraw the same way (idle escape hatch), but the
  // recoverable ones have no positions to unwind, so we label them so the choice is clear.
  const managedStables = info?.managedStables ?? [];
  const extraTokens = useMemo(() => (info?.idleExtra ?? []).map((e) => e.token), [info]);
  const isUnmanaged = (a?: Address) => !!a && extraTokens.some((t) => t.toLowerCase() === a.toLowerCase());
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

  const [requested, setRequested] = useState<Address | undefined>();
  const [amount, setAmount] = useState("");
  const [dest, setDest] = useState<Dest>("wallet");
  const [custom, setCustom] = useState("");
  const [idleFirst, setIdleFirst] = useState(true);
  // Advanced source selection (default: idle + all positions).
  const [idleSource, setIdleSource] = useState(true);
  const [deselected, setDeselected] = useState<Set<string>>(new Set());

  const recipient: string = dest === "wallet" ? owner ?? "" : dest === "manager" ? manager : custom;
  const flow = useWithdrawFlow(manager, chainId, recipient);

  /* eslint-disable react-hooks/set-state-in-effect -- one-shot prefill from the ?stable/?amount query on mount */
  useEffect(() => {
    const qsStable = search.get("stable");
    const qsAmount = search.get("amount");
    if (qsStable && isAddress(qsStable)) setRequested(qsStable as Address);
    if (qsAmount) setAmount(qsAmount);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /* eslint-enable react-hooks/set-state-in-effect */
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- default-select the first stable once the managed list loads
    if (!requested && stables?.length) setRequested(stables[0]);
  }, [stables, requested]);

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
    requested && stables.length
      ? idle.balances[idle.tokens.findIndex((s) => s.toLowerCase() === requested.toLowerCase())] ?? 0n
      : 0n;

  const positionsValueS = useMemo(() => valueInRequested(effPositions, requested), [effPositions, requested]);

  // All hooks are above this point — early-return only after them (rules-of-hooks).
  const available = (useIdle ? idleReq : 0n) + positionsValueS;

  const idleUse = parsed ? (useIdle ? (parsed < idleReq ? parsed : idleReq) : 0n) : 0n;
  const positionAmount = parsed ? parsed - idleUse : 0n;
  const planPos =
    positionAmount > 0n && requested && recipientValid
      ? planWithdrawPositions({ positions: effPositions, requestedStable: requested, amount: positionAmount, recipient: recipient as Address })
      : undefined;

  const busy = flow.busy;
  const planError = positionAmount > 0n ? planPos?.error : undefined;
  // Recipient == the manager itself ⇒ idle is already there, so the idle transfer is a wasteful no-op; skip it.
  const sameAsManager = recipientValid && recipient.toLowerCase() === manager.toLowerCase();
  const idleStep = idleUse > 0n && !sameAsManager;
  const submittable =
    !!parsed && parsed > 0n && recipientValid && !busy && !planError && (idleStep || !!planPos?.params) && parsed <= available;

  // The plan the form shows is an estimate. What gets signed is planned when the step fires, from a
  // read taken then — `withdrawTo` demands an exact amount and refuses to deliver less, so a plan as
  // old as the open form is a prediction, and in a mixed sequence the positions step used to be
  // planned before the idle transaction had even been sent (task_051).
  const selected = advanced ? deselected : undefined;
  async function freshPositionsPlan(req: Address, want: bigint) {
    const fresh = (await refetchPositions()).data ?? allPositions;
    const usable = fresh.filter(
      (p) =>
        p.liquidity > 0n &&
        (p.key.currency0.toLowerCase() === req.toLowerCase() || p.key.currency1.toLowerCase() === req.toLowerCase()) &&
        !selected?.has(p.salt.toLowerCase()),
    );
    return planWithdrawPositions({ positions: usable, requestedStable: req, amount: want, recipient: recipient as Address });
  }

  function execute() {
    if (!requested || !parsed) return;
    const req = requested;
    const s: WithdrawSeqStep[] = [];
    if (idleStep) {
      s.push({
        kind: "idle",
        plan: async () => {
          const fresh = await refetchInfo();
          const bal = idleOf(fresh ?? info, req);
          const send = idleUse < bal ? idleUse : bal;
          if (send <= 0n) return { error: "The manager no longer holds idle of that token." };
          return { items: [{ stable: req, amount: send }], recipient: recipient as Address };
        },
      });
    }
    if (positionAmount > 0n) s.push({ kind: "positions", plan: () => freshPositionsPlan(req, positionAmount) });
    flow.startSteps(s, { kind: positionAmount > 0n ? "positions" : "idle", usd: Number(amount) || undefined });
  }

  // Everything the manager can send out: any open position OR any non-zero idle balance.
  const hasIdle = idle.balances.some((b) => b > 0n);
  const hasAnything = allPositions.length > 0 || hasIdle;

  // Withdraw all: close every position (deliver requested-side) then sweep all idle (incl. freed
  // sides). With no positions it collapses to a single idle sweep — every managed stable in one tx.
  function executeAll() {
    if (!recipientValid || !hasAnything) return;
    const recip = recipient as Address;

    // Sweep whatever the manager actually holds, read when the step fires. After a close-all that is
    // the second transaction, so by then the freed sides have already landed in idle and the sweep can
    // take all of them — it no longer has to guess `current + freed − delivered` from a read taken
    // before the close was even sent, and no longer leaves the close's drift margin behind (task_051
    // undoes that part of task_050, which only existed because the figure had to be guessed).
    const sweepAll = async () => {
      const fresh = await refetchInfo();
      const { tokens, balances } = idleView(fresh ?? info);
      const items = tokens.map((s, i) => ({ stable: s, amount: balances[i] ?? 0n })).filter((x) => x.amount > 0n);
      if (!items.length) return { error: "The manager holds no idle to sweep." };
      return { items, recipient: recip };
    };

    if (allPositions.length === 0) {
      // Idle-only manager: sweep every idle balance (managed + unmanaged) in one batch tx. When the
      // target IS the manager, idle is already there ⇒ nothing to do.
      if (sameAsManager) return;
      flow.startSteps([{ kind: "idle", plan: sweepAll }], { kind: "all" });
      return;
    }

    if (!requested) return;
    const req = requested;
    // Close every position across all pools. Sweep idle (current + freed sides) to the recipient only
    // when the target isn't the manager — a self-transfer of idle back to the manager is a no-op.
    const steps: WithdrawSeqStep[] = [
      {
        kind: "positions",
        plan: async () => {
          const fresh = (await refetchPositions()).data ?? allPositions;
          return planCloseAll({ positions: fresh, requestedStable: req, recipient: recip });
        },
      },
    ];
    if (!sameAsManager) steps.push({ kind: "idle", plan: sweepAll });
    flow.startSteps(steps, { kind: "all" });
  }

  const destLabel = dest === "wallet" ? "my wallet" : dest === "manager" ? "Manager" : shortAddr(recipient || "0x", 6, 4);
  const positionsCount = planPos?.params?.pulls.length ?? 0;
  // Upper bound on the over-delivery that settles back to the manager, over the two sides that
  // produce it (each ≈ half the pull): the haircut on the swapped side, most of which the actual swap
  // loss eats, plus the drift margin the leg deliberately over-buys on the requested side — that one
  // comes back in full when the pool doesn't move (task_050). The haircut is per pool now (each at its
  // own fee), so the bound takes the widest one among the sources.
  const haircutBound = effPositions.reduce((m, p) => Math.max(m, withdrawHaircutBps(undefined, p.key.fee)), WITHDRAW_HAIRCUT_BPS);
  const previewDust = ((positionAmount / 2n) * BigInt(haircutBound + WITHDRAW_DRIFT_BPS)) / 10000n;
  const showPreview = !!parsed && parsed > 0n && parsed <= available && !planError && (idleUse > 0n || !!planPos?.params);
  const err = flow.error;
  const explorer = CHAIN_BY_ID[chainId]?.blockExplorers?.default?.url;
  const phaseKind = flow.phaseKind;
  const ctaLabel = busy
    ? phaseKind === "idle"
      ? "Withdrawing idle…"
      : phaseKind === "positions"
        ? "Unwinding positions…"
        : "Confirm in wallet…"
    : `Withdraw to ${destLabel}`;

  return (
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
        ) : flow.result ? (
          <WithdrawResult result={flow.result} meta={meta} onDone={() => { flow.dismissResult(); router.push(base); }} />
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
                  {managedStables.length > 0 && (
                    <optgroup label="In your pools">
                      {managedStables.map((c) => (
                        <option key={c} value={c}>
                          {meta(c).symbol}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {extraTokens.length > 0 && (
                    <optgroup label="Recoverable (no pool)">
                      {extraTokens.map((c) => (
                        <option key={c} value={c}>
                          {meta(c).symbol}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>
              {m && available > 0n && !isUnmanaged(requested) && (
                <div className="num mt-2 px-1 text-[11px] text-tx3">
                  idle {fmtAmount(useIdle ? idleReq : 0n, m.decimals, 2)} · in positions {fmtAmount(positionsValueS, m.decimals, 2)}
                </div>
              )}
              {isUnmanaged(requested) && m && (
                <div className="mt-2 px-1 text-[11px] text-tx3">
                  {m.symbol} isn&apos;t in any pool — it&apos;s sent straight to you, nothing is unwound.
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
                          if (on) n.add(k);
                          else n.delete(k);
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
            {/* Refused at signing: the fresh read no longer supports the plan, so nothing was sent. */}
            {flow.planError && !err && <Notice tone="danger">{flow.planError}</Notice>}
            {/* Mined and reverted: no write error to render, so without this the form just comes back
                empty-handed and the withdrawal looks like it silently did nothing. */}
            {flow.reverted && !err && (
              <Notice tone="danger">
                {flow.landed.length > 0
                  ? "This step of the withdrawal reverted. Earlier steps already went through, so some funds have moved — check the transactions below before retrying."
                  : "The transaction reverted — nothing was withdrawn and no funds moved."}{" "}
                Prices moved between planning and mining; re-enter the amount to plan it against the
                current state.
                {explorer && (
                  <span className="mt-1 block">
                    {flow.landed.map((h) => (
                      <a key={h} className="mr-3 underline" href={`${explorer}/tx/${h}`} target="_blank" rel="noreferrer">
                        Completed step {shortAddr(h, 6, 4)}
                      </a>
                    ))}
                    {flow.revertedHash && (
                      <a className="underline" href={`${explorer}/tx/${flow.revertedHash}`} target="_blank" rel="noreferrer">
                        Reverted transaction
                      </a>
                    )}
                  </span>
                )}
              </Notice>
            )}
            {/* Sent, receipt never read: not a revert, so no "nothing moved" — the step may have landed. */}
            {flow.receiptError && !err && !flow.reverted && (
              <ReceiptUnknownNotice hash={flow.unconfirmedHash} explorer={explorer} />
            )}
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
                  disabled={busy || !recipientValid || !hasAnything || (sameAsManager && allPositions.length === 0)}
                  onClick={executeAll}
                >
                  Withdraw all to {destLabel}
                </button>
                <p className="text-[11px] text-tx3">
                  {allPositions.length === 0
                    ? sameAsManager
                      ? "Idle is already on the manager — nothing to withdraw."
                      : "Sends every idle stablecoin to the destination in one transaction."
                    : sameAsManager
                      ? "Closes every position; proceeds stay on the manager (idle is not swept)."
                      : "Closes every position, then sends every idle balance — including the freed sides — to the destination (2 transactions). The sweep is sized after the close has landed, so nothing is left behind."}
                </p>
              </div>
            )}
          </div>
        )}

        {/* Converting idle is not a withdrawal — the money stays on the manager — but this is the
            screen where idle is looked at, and it retires the disabled "swap to native" checkbox that
            used to sit above claiming the contract could not do this. */}
        <SwapIdleCard
          manager={manager}
          chainId={chainId}
          info={info}
          meta={meta}
          onDone={() => {
            refetchInfo();
            refetchPositions();
          }}
        />
      </div>
  );
}

function safe<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}
