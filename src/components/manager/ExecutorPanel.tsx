"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { erc20Abi, type Address, type Hex } from "viem";
import { useAccount, useReadContracts, useSignTypedData, useSwitchChain } from "wagmi";
import { CHAIN_BY_ID, type SupportedChainId } from "@config/chains";
import { cancelMandate, fetchExecutorStatus, fetchExecutorTerms, postTopup, prepareMandate, revokeData, signable, subscribeMandate } from "@/lib/executorApi";
import { dueSummary, payHeaders, payOptions, pickPayChain, type PaymentDue } from "@/lib/watchApi";
import { shortAddr } from "@/lib/format";
import { Notice } from "@/components/ui/Notice";

// The cloud executor on the Operators page (task_273): the Depilot relayer runs this manager on a strategy as
// its operator, paid from prepaid credit. Three owner steps — allow the operator (a transaction), sign the
// mandate (no gas), add credit (a USDC authorization, no gas) — then the status. Rendered only when the
// service answers and the chain is one it runs on.

const day = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 10);
const chainName = (id: number) => CHAIN_BY_ID[id as SupportedChainId]?.name ?? `chain ${id}`;
const DEFAULT_STRATEGY = { stable: "envelop/compound", volatile: "envelop/follow-price" } as const;

export function ExecutorPanel(props: {
  chainId: number;
  manager: Address;
  isOwner: boolean;
  product?: "stable" | "volatile";
  operators: readonly Address[];
  setOperator: (op: Address, allowed: boolean) => void;
  operatorBusy: boolean;
}) {
  const { chainId, manager, isOwner, product, operators, setOperator, operatorBusy } = props;
  const { address, chainId: walletChain } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { signTypedDataAsync } = useSignTypedData();
  const qc = useQueryClient();
  const terms = useQuery({ queryKey: ["executor-terms"], queryFn: fetchExecutorTerms, staleTime: 10 * 60_000, retry: 1 });
  const supported = !!terms.data?.chains.includes(chainId);
  const statusKey = ["executor-status", chainId, manager.toLowerCase()];
  const status = useQuery({ queryKey: statusKey, queryFn: () => fetchExecutorStatus(chainId, manager), enabled: supported, refetchInterval: 60_000, retry: 1 });

  const [strategy, setStrategy] = useState<string>("");
  const [ops, setOps] = useState<string>("");
  const [usdcDay, setUsdcDay] = useState<string>("");
  const [amount, setAmount] = useState<string>("5");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [due, setDue] = useState<{ amount: number; due: PaymentDue } | null>(null);
  // The Telegram link comes only with a new mandate, to the one who signed it (task_273).
  const [telegram, setTelegram] = useState<string | null>(null);

  const options = due ? payOptions(due.due).filter((o) => CHAIN_BY_ID[o.chainId as SupportedChainId]) : [];
  const balances = useReadContracts({
    contracts: options.map((o) => ({ chainId: o.chainId as SupportedChainId, address: o.asset, abi: erc20Abi, functionName: "balanceOf" as const, args: [address!] as const })),
    allowFailure: true,
    query: { enabled: !!address && options.length > 0 },
  });
  const known = options.map((_, i) => {
    const r = balances.data?.[i];
    return r?.status === "success" ? (r.result as bigint) : undefined;
  });
  const payChain = !options.length ? (due && dueSummary(due.due)?.chainIds[0]) || undefined : balances.isLoading ? undefined : pickPayChain(options, known, [chainId, walletChain]);

  if (!terms.data || !supported || !status.data) return null;
  const t = terms.data;
  const s = status.data;
  const isOperator = operators.some((o) => o.toLowerCase() === t.operator.toLowerCase());
  const m = s.mandate;
  // The server decides "running" (expiry, revocation, a stop) — no clock read in render.
  const active = s.running;
  const chosen = strategy || (product ? DEFAULT_STRATEGY[product] : "");

  const onChain = async (id: number) => {
    if (walletChain !== id) await switchChainAsync({ chainId: id as SupportedChainId });
  };
  const run = async (what: string, f: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await f();
    } catch (e) {
      const msg = (e as { shortMessage?: string; message?: string }).shortMessage ?? (e as Error).message ?? String(e);
      setError(/rejected|denied/i.test(msg) ? "Cancelled in the wallet." : msg);
    } finally {
      setBusy(null);
    }
  };
  const refresh = () => qc.invalidateQueries({ queryKey: statusKey });

  const sign = () =>
    run("sign", async () => {
      await onChain(chainId);
      const p = await prepareMandate({
        chainId,
        manager,
        strategy: chosen,
        ...(ops ? { maxOpsPerDay: Number(ops) } : {}),
        ...(usdcDay ? { maxUsdcPerDay: Number(usdcDay) } : {}),
      });
      const signature = (await signTypedDataAsync(signable(p.typedData) as Parameters<typeof signTypedDataAsync>[0])) as Hex;
      const r = await subscribeMandate(chainId, p.typedData.message, signature);
      setTelegram(r.telegram ?? null);
      await refresh();
    });

  const stop = () =>
    run("stop", async () => {
      await onChain(chainId);
      const td = await revokeData(chainId, manager);
      const signature = (await signTypedDataAsync(signable(td) as Parameters<typeof signTypedDataAsync>[0])) as Hex;
      await cancelMandate(chainId, td.message, signature);
      await refresh();
    });

  const topup = () =>
    run("topup", async () => {
      const a = Number(amount);
      const r = await postTopup(chainId, manager, a);
      if ("due" in r) setDue({ amount: a, due: r.due });
      else await refresh();
    });

  const pay = () =>
    run("pay", async () => {
      if (!due || !address || !payChain) return;
      await onChain(payChain);
      const headers = await payHeaders(due.due, { address, signTypedData: (x) => signTypedDataAsync(x as Parameters<typeof signTypedDataAsync>[0]) }, payChain);
      const r = await postTopup(chainId, manager, due.amount, headers);
      if ("due" in r) throw new Error(((r.due.required as { error?: string }).error ?? "The payment was not accepted") + ".");
      setDue(null);
      await refresh();
    });

  const summary = due ? dueSummary(due.due) : null;
  const input = "num w-24 rounded-[11px] border border-line2 bg-bg px-3 py-2 text-[13px] outline-none placeholder:text-tx3";

  return (
    <div data-testid="executor-panel" className="card space-y-3 p-4 text-[12.5px] leading-relaxed text-tx2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-[15px] font-semibold text-tx">Cloud executor</h2>
        <span className={s.running ? "pill" : "text-tx3"}>{s.running ? "Running" : m ? "Stopped" : "Off"}</span>
      </div>
      <p>
        Depilot&apos;s executor can run this manager on a strategy for you — recenter, reinvest, allocate idle funds —
        as an operator: it can never withdraw. Each operation it sends is paid from prepaid credit: its gas ×{" "}
        {t.pricing.markup}, at least ${t.pricing.minOperationUsdc[String(chainId)] ?? "0.02"} on {chainName(chainId)}. Unused credit is not refunded.
      </p>

      {m && (
        <div className="space-y-1 rounded-[11px] border border-line p-3">
          <div>
            Strategy <span className="num text-tx">{m.strategy}</span> · up to {m.maxOpsPerDay} operations and ${m.maxUsdcPerDay} a day · until {day(m.expiresAt)}
          </div>
          <div>
            Credit <span className="num text-tx">${s.creditUsdc.toFixed(2)}</span> · today {s.today.operations} operation(s), ${s.today.chargedUsdc.toFixed(2)}
          </div>
          {!s.running && s.why && <div className="text-warn">{s.why}</div>}
          {s.telegramConnected ? (
            <div className="text-tx3">Telegram connected — /stop in the bot ends it.</div>
          ) : (
            telegram && (
              <div>
                <a href={telegram} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">
                  Connect Telegram
                </a>{" "}
                to hear when it acts, holds a decision for you, or stops.
              </div>
            )
          )}
          {s.notes.length > 0 && (
            <ul className="mt-1 space-y-0.5 text-[12px] text-tx3">
              {s.notes.slice(-5).map((n) => (
                <li key={`${n.t}-${n.text}`}>
                  {new Date(n.t * 1000).toISOString().slice(5, 16).replace("T", " ")} — {n.text}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {!isOwner ? (
        <p className="text-tx3">Only the owner can turn the executor on or off.</p>
      ) : (
        <div className="space-y-3">
          {/* Step 1: the operator — a transaction from the owner's wallet. */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-tx">1.</span>
            {isOperator ? (
              <span>
                Operator <span className="num">{shortAddr(t.operator)}</span> allowed.
              </span>
            ) : (
              <>
                <span>
                  Allow the executor <span className="num">{shortAddr(t.operator)}</span> as an operator.
                </span>
                <button className="btn-accent" disabled={operatorBusy} onClick={() => setOperator(t.operator, true)}>
                  {operatorBusy ? "…" : "Allow"}
                </button>
              </>
            )}
          </div>

          {/* Step 2: the mandate — a signature, no gas. */}
          {!active && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-tx">2.</span>
              <input className="num min-w-[12rem] flex-1 rounded-[11px] border border-line2 bg-bg px-3 py-2 text-[13px] outline-none" value={chosen} onChange={(e) => setStrategy(e.target.value.trim())} aria-label="Strategy" />
              <input className={input} placeholder={`${t.mandateDefaults.maxOpsPerDay} ops/day`} value={ops} onChange={(e) => setOps(e.target.value.replace(/\D/g, ""))} aria-label="Operations a day" />
              <input className={input} placeholder={`$${t.mandateDefaults.maxUsdcPerDay}/day`} value={usdcDay} onChange={(e) => setUsdcDay(e.target.value.replace(/[^\d.]/g, ""))} aria-label="USDC a day" />
              <button className="btn-accent" disabled={!isOperator || !chosen || !!busy} onClick={sign}>
                {busy === "sign" ? "…" : "Sign mandate"}
              </button>
            </div>
          )}

          {/* Step 3: credit — a USDC authorization (x402), no gas. */}
          {m && !m.revokedAt && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-tx">3.</span>
              <span>Add credit, USDC</span>
              <input className={input} value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} aria-label="Top-up amount" />
              {!due ? (
                <button className="btn-accent" disabled={!!busy || Number(amount) < t.topup.minUsdc || Number(amount) > t.topup.maxUsdc} onClick={topup}>
                  {busy === "topup" ? "…" : "Top up"}
                </button>
              ) : (
                <button className="btn-accent" disabled={!!busy || !payChain} onClick={pay}>
                  {busy === "pay" ? "…" : `Pay ${summary?.usdc ?? due.amount} USDC${payChain ? ` on ${chainName(payChain)}` : ""}`}
                </button>
              )}
              {due && payChain === null && <span className="text-warn">Not enough USDC on {options.map((o) => chainName(o.chainId)).join(" or ")}.</span>}
            </div>
          )}

          {active && (
            <button className="text-[12.5px] font-semibold text-tx3 transition hover:text-danger disabled:opacity-50" disabled={!!busy} onClick={stop}>
              {busy === "stop" ? "Stopping…" : "Stop the executor"}
            </button>
          )}
        </div>
      )}

      {error && <Notice tone="warn">{error}</Notice>}
    </div>
  );
}
