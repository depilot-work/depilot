"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { erc20Abi, type Address, type Hex } from "viem";
import { useAccount, useReadContracts, useSignTypedData, useSwitchChain } from "wagmi";
import type { SupportedChainId } from "@config/chains";
import { CHAIN_BY_ID } from "@config/chains";
import { useWatchStrategy, useWatchTerms, useWatches } from "@/hooks/useWatch";
import { UNWATCH_TYPES, WATCH_TYPES, watchDomain, type WatchMode, type WatchView } from "@/lib/watch";
import { dueSummary, payHeaders, payOptions, pickPayChain, postUnwatch, postWatch, type PaymentDue, type SignedWatch, type Subscribed } from "@/lib/watchApi";

// The Watcher on the strategy banner (task_232): turn it on for the positions placed by the strategy,
// see it running, connect Telegram, turn it off. It holds no key: what it sends is a link to the
// action, which the owner signs here. Two signatures at most to turn it on — the watch (proof of
// ownership, on the manager's chain) and, when it is paid, a USDC authorization (x402, no gas).
//
// Rendered only when the service answers: a build or a host without the Watcher shows nothing.

const day = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 10);
const span = (sec: number) => (sec % 86_400 === 0 ? `${sec / 86_400} d` : sec >= 3600 ? `${Math.round(sec / 3600)} h` : `${Math.round(sec / 60)} min`);
const chainName = (id: number) => CHAIN_BY_ID[id as SupportedChainId]?.name ?? `chain ${id}`;
const usdc = (x: bigint) => (Number(x) / 1e6).toFixed(2);

// `isOwner` comes from the banner's role read (task_248): every control here is the owner's signature.
export function WatchPanel({ chainId, manager, strategyId, salts, isOwner }: { chainId: number; manager: Address; strategyId: string; salts: string[]; isOwner: boolean }) {
  const { address, chainId: walletChain } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { signTypedDataAsync } = useSignTypedData();
  const qc = useQueryClient();
  const terms = useWatchTerms();
  const watches = useWatches(chainId, terms.data ? manager : undefined);
  const info = useWatchStrategy(strategyId, !!terms.data);
  const [mode, setMode] = useState<WatchMode>("owner");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [due, setDue] = useState<{ signed: SignedWatch; due: PaymentDue } | null>(null);
  const [telegram, setTelegram] = useState<string | null>(null);

  // task_241: the wallet's USDC on every network the 402 offers, read once the payment is due — the
  // payment goes where the price is covered, not blindly to the manager's chain.
  // Only networks this app's wallet config knows (Base Sepolia, offered on staging, is not one).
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
  // No network this app can read (staging): the first one offered, as before task_241.
  const payChain = !options.length
    ? (due && dueSummary(due.due)?.chainIds[0]) || undefined
    : balances.isLoading
      ? undefined
      : pickPayChain(options, known, [chainId, walletChain]);

  if (!terms.data || !watches.data || !info.data) return null;
  const t = terms.data;
  const active = watches.data.find((w) => w.strategy.id === strategyId && w.status === "active");
  // A strategy the Watcher cannot follow is not offered (task_233); an existing watch still shows, to be turned off.
  if (!info.data.ok && !active) return null;
  const notifyOnly = (active?.strategy.action ?? (info.data.ok ? info.data.action : "recenter")) === "notify";
  const wait = info.data.ok ? span(info.data.waitSec) : null;
  // task_234: one paid period per manager — another strategy's active watch already covers this one.
  const coveredUntil = Math.max(0, ...watches.data.filter((w) => w.status === "active" && w.strategy.id !== strategyId).map((w) => w.until));
  // Positions bound to the strategy since the watch was signed: added with one more signature, free.
  const fresh = active ? salts.filter((x) => !active.positions.some((p) => p.toLowerCase() === x.toLowerCase())) : [];

  const onChain = async (id: number) => {
    if (walletChain !== id) await switchChainAsync({ chainId: id as SupportedChainId });
  };
  const run = async (what: string, f: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await f();
    } catch (e) {
      const m = (e as { shortMessage?: string; message?: string }).shortMessage ?? (e as Error).message ?? String(e);
      setError(/rejected|denied/i.test(m) ? "Cancelled in the wallet." : m);
    } finally {
      setBusy(null);
    }
  };
  const done = async (r: Subscribed) => {
    setDue(null);
    setTelegram(r.telegram);
    await qc.invalidateQueries({ queryKey: ["watches", chainId, manager.toLowerCase()] });
  };

  const sign = (opts: { mode: WatchMode; extend?: boolean; positions?: string[] }) =>
    run("sign", async () => {
      await onChain(chainId);
      const issuedAt = Math.floor(Date.now() / 1000);
      const positions = (opts.positions ?? active?.positions ?? salts) as Hex[];
      const message = { manager, strategy: strategyId, positions, mode: opts.mode, issuedAt: BigInt(issuedAt) };
      const signature = await signTypedDataAsync({ domain: watchDomain(chainId), types: WATCH_TYPES, primaryType: "Watch", message });
      const signed: SignedWatch = { chainId, message: { ...message, issuedAt: String(issuedAt) }, signature, ...(opts.extend ? { extend: true } : {}) };
      const r = await postWatch(signed);
      if ("due" in r) setDue({ signed, due: r.due });
      else await done(r.ok);
    });

  const pay = () =>
    run("pay", async () => {
      if (!due || !address) return;
      if (!payChain) return;
      await onChain(payChain);
      const headers = await payHeaders(due.due, { address, signTypedData: (m) => signTypedDataAsync(m as Parameters<typeof signTypedDataAsync>[0]) }, payChain);
      const r = await postWatch(due.signed, headers);
      if ("due" in r) throw new Error(((r.due.required as { error?: string }).error ?? "The payment was not accepted") + ".");
      await done(r.ok);
    });

  const stop = (w: WatchView) =>
    run("stop", async () => {
      await onChain(chainId);
      const issuedAt = Math.floor(Date.now() / 1000);
      const message = { manager, strategy: w.strategy.id, issuedAt: BigInt(issuedAt) };
      const signature = await signTypedDataAsync({ domain: watchDomain(chainId), types: UNWATCH_TYPES, primaryType: "Unwatch", message });
      await postUnwatch({ chainId, message: { ...message, issuedAt: String(issuedAt) }, signature });
      setTelegram(null);
      await qc.invalidateQueries({ queryKey: ["watches", chainId, manager.toLowerCase()] });
    });

  const price =
    t.priceUsdc > 0 && coveredUntil > 0
      ? `Already paid for this manager until ${day(coveredUntil)}, so this one costs nothing and ends with it`
      : t.priceUsdc > 0
        ? `${t.priceUsdc} USDC per ${t.periodDays} days for the whole manager — every strategy and position on it — paid on ${t.payment ? chainName(Number(t.payment.network.split(":")[1])) : "Base"}`
        : `Free during the beta, ${t.periodDays} days`;
  const summary = due ? dueSummary(due.due) : null;

  return (
    <div data-testid="strategy-watch" className="mt-3 border-t border-accent-line pt-2.5 text-[12px] leading-relaxed text-tx2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="text-[12.5px] font-semibold text-accent">Watcher</span>
        {active && (
          <span className="text-tx3">
            On until {day(active.until)}
            {active.mode === "agent" ? " · auditing your agent" : ""}
            {active.telegram ? " · Telegram connected" : ""}
          </span>
        )}
      </div>

      {active ? (
        <>
          {isOwner && fresh.length > 0 && (
            <p className="mt-1">
              {fresh.length === 1 ? "One new position follows" : `${fresh.length} new positions follow`} the strategy but is not watched yet.{" "}
              <button
                onClick={() => sign({ mode: active.mode, positions: [...active.positions, ...fresh] })}
                disabled={!!busy}
                className="text-accent underline underline-offset-2 disabled:opacity-50"
              >
                {busy === "sign" ? "Sign in your wallet…" : fresh.length === 1 ? "Watch it too" : `Watch them too`}
              </button>{" "}
              <span className="text-tx3">— one signature, no payment.</span>
            </p>
          )}
          <p className="mt-1">
            {notifyOnly
              ? "The Watcher tells you when a position has been out of range long enough to matter. This strategy keeps its range, so there is nothing to sign: leave it, or move it yourself."
              : active.mode === "agent"
                ? "Your agent acts. The Watcher checks it against the strategy and tells you when the agent misses a recenter."
                : "The Watcher checks these positions against the strategy and tells you when it calls for a recenter. You sign it here, with your own wallet."}{" "}
            {active.positions.length === 1 ? "One position" : `${active.positions.length} positions`} watched.
          </p>
          {isOwner && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {telegram ? (
                <a href={telegram} target="_blank" rel="noreferrer" className="btn-accent px-3 py-1.5 text-[12px]">
                  Connect Telegram
                </a>
              ) : (
                !active.telegram &&
                t.telegramBot && (
                  <button onClick={() => sign({ mode: active.mode })} disabled={!!busy} className="btn-ghost px-3 py-1.5 text-[12px]">
                    {busy === "sign" ? "Sign in your wallet…" : "Get a Telegram link"}
                  </button>
                )
              )}
              {t.priceUsdc > 0 && (
                <button
                  onClick={() => sign({ mode: active.mode, extend: true })}
                  disabled={!!busy}
                  className="btn-ghost px-3 py-1.5 text-[12px]"
                  title="Extends every watch on this manager"
                >
                  Extend by {t.periodDays} days
                </button>
              )}
              <button onClick={() => stop(active)} disabled={!!busy} className="px-1 text-[12px] text-tx3 underline underline-offset-2 hover:text-tx">
                {busy === "stop" ? "Sign in your wallet…" : "Turn off"}
              </button>
            </div>
          )}
          {isOwner && t.priceUsdc > 0 && <p className="mt-1 text-tx3">Paid until {day(active.until)}: turning it back on before then is free.</p>}
        </>
      ) : (
        <>
          <p className="mt-1">
            {notifyOnly
              ? `We watch the positions you placed by this strategy and tell you, in Telegram and here, when one has been out of range${wait ? ` for ${wait}` : ""} — it earns no fees then. This strategy keeps its range, so there is nothing to sign; the choice is yours.`
              : "We watch the positions you placed by this strategy and tell you, in Telegram and here, when the strategy calls for a recenter. You sign it yourself."}{" "}
            The Watcher holds no key and can move nothing. {price}.
          </p>
          {isOwner && salts.length === 0 && <p className="mt-1 text-tx3">Place liquidity by the strategy first, or have it follow positions already in its pool (above): the Watcher follows the strategy&apos;s positions.</p>}
          {isOwner && salts.length > 0 && !due && (
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
              {!notifyOnly && (
                <div role="radiogroup" aria-label="Who acts" className="flex overflow-hidden rounded-[9px] border border-line2 text-[11.5px]">
                  {(
                    [
                      ["owner", "I act myself"],
                      ["agent", "My agent acts"],
                    ] as const
                  ).map(([m, label]) => (
                    <button
                      key={m}
                      role="radio"
                      aria-checked={mode === m}
                      onClick={() => setMode(m)}
                      className={`px-2.5 py-1 ${mode === m ? "bg-accent-soft font-semibold text-accent" : "text-tx2 hover:text-tx"}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
              <button onClick={() => sign({ mode: notifyOnly ? "owner" : mode })} disabled={!!busy} className="btn-accent px-3 py-1.5 text-[12px]">
                {busy === "sign" ? "Sign in your wallet…" : "Turn on the Watcher"}
              </button>
            </div>
          )}
          {mode === "agent" && !notifyOnly && !due && isOwner && salts.length > 0 && (
            <p className="mt-1 text-tx3">With an agent the Watcher stays quiet while the agent does its job, and speaks up {Math.round(t.agentGraceSec / 3600)} h after the strategy&apos;s wait if it did not.</p>
          )}
        </>
      )}

      {due && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {payChain !== null && (
            <button onClick={pay} disabled={!!busy || !payChain} className="btn-accent px-3 py-1.5 text-[12px]">
              {busy === "pay" ? "Sign the payment…" : `Pay ${summary?.usdc ?? t.priceUsdc} USDC${payChain ? ` on ${chainName(payChain)}` : ""}`}
            </button>
          )}
          <span className={payChain === null ? "text-danger" : "text-tx3"}>
            {payChain === undefined
              ? "Checking your USDC…"
              : payChain === null
                ? `Not enough USDC: ${options.map((o, i) => `${known[i] === undefined ? "?" : usdc(known[i]!)} on ${chainName(o.chainId)}`).join(", ")}; ${summary?.usdc ?? t.priceUsdc} needed on one of them. Top up, then pay.`
                : "One signature, no gas."}
          </span>
          <button onClick={() => setDue(null)} className="px-1 text-tx3 underline underline-offset-2">
            Cancel
          </button>
        </div>
      )}
      {error && <p className="mt-1.5 text-[11.5px] text-danger">{error}</p>}
    </div>
  );
}
