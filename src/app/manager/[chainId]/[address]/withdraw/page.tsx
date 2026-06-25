"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { isAddress, parseUnits, type Address } from "viem";
import { useAccount } from "wagmi";
import { isChainDeployed } from "@/lib/contracts";
import { useManagerInfo } from "@/hooks/useManagerInfo";
import { usePortfolio } from "@/hooks/usePortfolio";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { useWithdraw } from "@/hooks/useWithdraw";
import { ManagerNav } from "@/components/ManagerNav";
import { useMode } from "@/mode/ModeProvider";
import { planWithdrawSimple, type WithdrawToParams } from "@/lib/planner/withdraw";
import { fmtAmount, shortAddr } from "@/lib/format";

const stringifyParams = (p: WithdrawToParams) =>
  JSON.stringify(p, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2);

function parseParams(text: string): WithdrawToParams {
  const o = JSON.parse(text);
  return {
    recipient: o.recipient,
    requestedStable: o.requestedStable,
    amount: BigInt(o.amount),
    pulls: (o.pulls ?? []).map((s: any) => ({ poolId: s.poolId, liquidityToPull: BigInt(s.liquidityToPull) })),
    swaps: (o.swaps ?? []).map((w: any) => ({
      poolId: w.poolId,
      zeroForOne: !!w.zeroForOne,
      amountSpecified: BigInt(w.amountSpecified),
      sqrtPriceLimitX96: BigInt(w.sqrtPriceLimitX96),
    })),
    reinvestRemainder: !!o.reinvestRemainder,
  };
}

export default function WithdrawPage({ params }: { params: { chainId: string; address: string } }) {
  const router = useRouter();
  const chainId = Number(params.chainId);
  const manager = params.address as Address;
  const base = `/manager/${chainId}/${manager}`;
  const { address: owner } = useAccount();
  const { mode } = useMode();
  const advanced = mode === "advanced";

  const { data: info } = useManagerInfo(manager, chainId);
  const { data: positions } = usePortfolio(manager, chainId);
  const stables = info?.managedStables;

  const currencies = useMemo(() => {
    const set = new Set<string>();
    stables?.forEach((c) => set.add(c.toLowerCase()));
    positions?.forEach((p) => {
      set.add(p.key.currency0.toLowerCase());
      set.add(p.key.currency1.toLowerCase());
    });
    return [...set] as Address[];
  }, [stables, positions]);
  const { get: meta } = useTokenMetas(currencies, chainId);

  const [requested, setRequested] = useState<Address | undefined>();
  const [amount, setAmount] = useState("");
  const [recipient, setRecipient] = useState("");
  const [posIdx, setPosIdx] = useState(0);
  const [rawText, setRawText] = useState("");
  const [rawErr, setRawErr] = useState<string>();

  const { withdraw, hash, isPending, isConfirming, isConfirmed, error } = useWithdraw(manager, chainId);

  useEffect(() => {
    if (!requested && stables?.length) setRequested(stables[0]);
  }, [stables, requested]);
  useEffect(() => {
    if (!recipient && owner) setRecipient(owner);
  }, [owner, recipient]);
  useEffect(() => {
    if (isConfirmed) router.push(base);
  }, [isConfirmed, base, router]);

  if (!isChainDeployed(chainId)) {
    return <div className="panel p-6 text-warn">StableLP is not deployed on this chain.</div>;
  }

  const m = requested ? meta(requested) : undefined;
  const parsed = amount && m ? safe(() => parseUnits(amount, m.decimals)) : undefined;

  // Retail: positions whose pair contains the requested stable.
  const candidates = (positions ?? []).filter(
    (p) =>
      p.liquidity > 0n &&
      requested &&
      (p.key.currency0.toLowerCase() === requested.toLowerCase() ||
        p.key.currency1.toLowerCase() === requested.toLowerCase()),
  );
  const position = candidates[Math.min(posIdx, candidates.length - 1)];

  const plan =
    !advanced && position && requested && parsed && parsed > 0n && isAddress(recipient)
      ? planWithdrawSimple({ position, requestedStable: requested, amount: parsed, recipient: recipient as Address })
      : undefined;

  const retailSubmittable = !!plan?.params && !isPending && !isConfirming;

  function submitRetail() {
    if (plan?.params) withdraw(plan.params);
  }
  function submitRaw() {
    try {
      setRawErr(undefined);
      withdraw(parseParams(rawText));
    } catch (e) {
      setRawErr((e as Error).message);
    }
  }

  // Seed the Advanced editor from the current retail plan (or a skeleton).
  function seedRaw() {
    const skeleton: WithdrawToParams = plan?.params ?? {
      recipient: (isAddress(recipient) ? recipient : owner ?? "0x") as Address,
      requestedStable: (requested ?? "0x") as Address,
      amount: parsed ?? 0n,
      pulls: position ? [{ poolId: position.salt, liquidityToPull: 0n }] : [],
      swaps: [],
      reinvestRemainder: false,
    };
    setRawText(stringifyParams(skeleton));
  }

  return (
    <div className="space-y-5">
      <Link href="/" className="text-xs text-muted hover:text-fg">
        ← all managers
      </Link>
      <ManagerNav base={base} />
      <h1 className="text-lg font-semibold">Withdraw</h1>
      <p className="text-sm text-muted">
        Delivers the requested stable straight to a recipient (never lands on the manager/owner balance).
        Owner-only.
      </p>

      {!owner && <div className="panel p-6 text-muted">Connect a wallet.</div>}

      {owner && (
        <div className="panel space-y-4 p-4">
          <div>
            <label className="mb-1 block text-xs text-muted">Requested stable</label>
            <div className="flex flex-wrap gap-2">
              {stables?.map((c) => (
                <button
                  key={c}
                  className={`btn ${requested?.toLowerCase() === c.toLowerCase() ? "btn-accent" : ""}`}
                  onClick={() => setRequested(c)}
                >
                  {meta(c).symbol}
                </button>
              ))}
            </div>
          </div>

          <AmtInput label={`Amount (${m?.symbol ?? "?"})`} value={amount} onChange={setAmount} />

          <div>
            <label className="mb-1 block text-xs text-muted">Recipient</label>
            <input
              className="w-full rounded-md border border-border bg-panel-2 p-2 num text-sm"
              value={recipient}
              onChange={(e) => setRecipient(e.target.value)}
            />
            {recipient && !isAddress(recipient) && <p className="mt-1 text-xs text-danger">Invalid address.</p>}
          </div>

          {!advanced ? (
            <>
              {candidates.length === 0 ? (
                <p className="text-xs text-warn">No open position holds the requested stable.</p>
              ) : (
                <div>
                  <label className="mb-1 block text-xs text-muted">From position</label>
                  <select className="btn w-full" value={posIdx} onChange={(e) => setPosIdx(Number(e.target.value))}>
                    {candidates.map((p, i) => (
                      <option key={p.salt} value={i}>
                        {meta(p.key.currency0).symbol}/{meta(p.key.currency1).symbol} · principal{" "}
                        {fmtAmount(
                          p.key.currency0.toLowerCase() === requested?.toLowerCase() ? p.amount0 : p.amount1,
                          m?.decimals ?? 18,
                          2,
                        )}{" "}
                        {m?.symbol}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {plan?.error && <p className="text-xs text-danger">{plan.error}</p>}
              {plan?.params && (
                <p className="num text-xs text-muted">
                  pull <span className="text-fg">{plan.params.pulls[0].liquidityToPull.toString()}</span> liquidity from{" "}
                  {shortAddr(plan.params.pulls[0].poolId, 10, 6)}
                </p>
              )}
              <button className="btn btn-accent w-full" disabled={!retailSubmittable} onClick={submitRetail}>
                {isPending ? "Confirm in wallet…" : isConfirming ? "Withdrawing…" : "Withdraw"}
              </button>
            </>
          ) : (
            <div className="space-y-2 border-t border-border pt-3">
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold text-muted">Advanced — raw WithdrawToParams</div>
                <button className="btn text-xs" onClick={seedRaw}>
                  seed from form
                </button>
              </div>
              <textarea
                className="h-64 w-full rounded-md border border-border bg-panel-2 p-2 num text-xs"
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder='{ "recipient": "0x…", "requestedStable": "0x…", "amount": "…", "pulls": [...], "swaps": [...], "reinvestRemainder": false }'
              />
              {rawErr && <p className="text-xs text-danger">{rawErr}</p>}
              <button className="btn btn-accent w-full" disabled={!rawText || isPending || isConfirming} onClick={submitRaw}>
                {isPending ? "Confirm in wallet…" : isConfirming ? "Withdrawing…" : "Withdraw (raw)"}
              </button>
            </div>
          )}

          {hash && <div className="num text-xs text-muted">tx: {hash}</div>}
          {error && <div className="text-xs text-danger">{(error as Error).message}</div>}
        </div>
      )}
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

function AmtInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <label className="mb-1 block text-xs text-muted">{label}</label>
      <input
        className="w-full rounded-md border border-border bg-panel-2 p-2 num text-sm"
        placeholder="0.0"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}
