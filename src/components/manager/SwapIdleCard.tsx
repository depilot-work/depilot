"use client";

import { useMemo, useState } from "react";
import { formatUnits, parseUnits, type Address } from "viem";
import { useWithdraw } from "@/hooks/useWithdraw";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { useToast } from "@/components/ui/Toast";
import { Notice } from "@/components/ui/Notice";
import { PreviewRow } from "@/components/ui/DataRow";
import { RevertNotice } from "@/components/ui/RevertNotice";
import { InfoHint } from "@/components/ui/InfoHint";
import { planIdleSwap, routeForPair } from "@/lib/planner/idleSwap";
import { WITHDRAW_SLIPPAGE_BPS } from "@/lib/planner/withdraw";
import { fmtAmount, fmtFeePct } from "@/lib/format";
import { friendlyError } from "@/lib/errors";
import type { ManagerView } from "@/lib/types";
import { track } from "@/lib/analytics";

// Convert idle from one of the manager's currencies into another, in one transaction, without the
// money leaving the manager. See lib/planner/idleSwap.ts for why this needs no new contract code.
//
// It lives on the Withdraw tab rather than in a sixth nav entry: this screen already offers "Manager"
// as a destination and already explains that a self-destination leaves funds inside. Until now it also
// carried a disabled "Swap all to native (coming soon)" checkbox whose tooltip said the contract could
// not do this — which was true only for currencies the manager was never configured with.
export function SwapIdleCard({
  manager,
  chainId,
  info,
  meta,
  onDone,
}: {
  manager: Address;
  chainId: number;
  info: ManagerView | undefined;
  meta: (a: Address) => { symbol: string; decimals: number };
  onDone: () => void;
}) {
  const toast = useToast();
  const hook = useWithdraw(manager, chainId);

  // Only pool currencies: a swap can only run inside a configured pool, so idleExtra ("recoverable")
  // tokens have no route by construction and must not appear as choices.
  const tokens = useMemo(() => info?.managedStables ?? [], [info]);
  const pools = useMemo(() => info?.pools ?? [], [info]);

  const [from, setFrom] = useState<Address | undefined>();
  const [to, setTo] = useState<Address | undefined>();
  const [amount, setAmount] = useState("");
  const [slippageBps, setSlippageBps] = useState(WITHDRAW_SLIPPAGE_BPS);

  const fromSel = from ?? tokens[0];
  // Default the destination to something actually reachable, rather than to a pair with no pool.
  const toSel = to ?? tokens.find((t) => t.toLowerCase() !== fromSel?.toLowerCase() && !!routeForPair(pools, fromSel!, t));

  const fromMeta = fromSel ? meta(fromSel) : undefined;
  const toMeta = toSel ? meta(toSel) : undefined;
  const idleFrom = useMemo(() => {
    const i = tokens.findIndex((t) => t.toLowerCase() === fromSel?.toLowerCase());
    return i >= 0 ? info?.idleBalances[i] ?? 0n : 0n;
  }, [tokens, fromSel, info]);

  let parsed = 0n;
  let parseError = false;
  if (amount && fromMeta) {
    try {
      parsed = parseUnits(amount, fromMeta.decimals);
    } catch {
      parseError = true;
    }
  }

  const { plan, error } =
    fromSel && toSel && parsed > 0n && !parseError
      ? planIdleSwap({ pools, from: fromSel, to: toSel, amountIn: parsed, idleFrom, manager, slippageBps })
      : { plan: undefined, error: undefined };

  // The swap runs in a pool this manager is an LP in, so a large conversion moves the price of its own
  // position. `liquidity` came with the pool list, so this warning is free.
  const route = fromSel && toSel ? routeForPair(pools, fromSel, toSel) : undefined;
  const deep = route?.liquidity ?? 0n;
  const heavy = plan !== undefined && deep > 0n && parsed * 10n > deep;

  useOnConfirmed(hook.isConfirmed, () => {
    toast(`Converted ${fromMeta?.symbol ?? ""} → ${toMeta?.symbol ?? ""}`);
    setAmount("");
    onDone();
  });

  if (tokens.length < 2) return null;

  const busy = hook.isPending || hook.isConfirming;
  const canSubmit = !!plan && !busy;

  return (
    <div className="card space-y-4 p-5">
      <div className="flex items-center gap-1.5">
        <h2 className="font-display text-[15px] font-semibold">Convert idle</h2>
        <InfoHint
          label="Convert idle"
          text="Swaps idle balance from one of this Manager's currencies into another, inside one of its own pools. The funds never leave the Manager — they arrive back as idle, ready to allocate. Only the Manager's configured pools can be used, so only pairs it was created with are reachable, and only the NFT owner can do this: an operator or agent cannot. The 10% protocol fee does not apply, because no trading fees are being realised — you pay the pool's swap fee and nothing else."
        />
      </div>

      <div className="rounded-[12px] border border-line2 bg-bg p-3.5">
        <div className="mb-2 flex items-center justify-between text-[11.5px] text-tx3">
          <span>From</span>
          <span className="num">Idle: {fromMeta ? `${fmtAmount(idleFrom, fromMeta.decimals, 4)} ${fromMeta.symbol}` : "—"}</span>
        </div>
        <div className="flex items-center gap-2">
          <input
            className="num min-w-0 flex-1 bg-transparent text-[22px] outline-none placeholder:text-tx3"
            placeholder="0.00"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            aria-label="Amount to convert"
          />
          {fromMeta && idleFrom > 0n && (
            <button className="btn px-2.5 py-1.5 text-[11px]" onClick={() => setAmount(formatUnits(idleFrom, fromMeta.decimals))}>
              MAX
            </button>
          )}
          <select
            className="btn num cursor-pointer py-1.5"
            value={fromSel ?? ""}
            aria-label="Currency to convert from"
            onChange={(e) => {
              setFrom(e.target.value as Address);
              setTo(undefined); // re-default the destination against the new source's routes
            }}
          >
            {tokens.map((c) => (
              <option key={c} value={c}>
                {meta(c).symbol}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 px-1">
        <span className="text-[12px] text-tx3">To</span>
        <select
          className="btn num cursor-pointer py-1.5"
          value={toSel ?? ""}
          aria-label="Currency to convert into"
          onChange={(e) => setTo(e.target.value as Address)}
        >
          {tokens
            .filter((c) => c.toLowerCase() !== fromSel?.toLowerCase())
            .map((c) => (
              <option key={c} value={c}>
                {meta(c).symbol}
              </option>
            ))}
        </select>
      </div>

      {plan && toMeta && route && (
        <div className="space-y-1.5 rounded-[12px] border border-line bg-s1 p-3.5 text-[12px]">
          <PreviewRow k="Route" v={`${fromMeta?.symbol} → ${toMeta.symbol} · ${fmtFeePct(route.key.fee)} pool`} />
          {/* Net of the pool fee (task_112): the number the pool can deliver, not the spot value. */}
          <PreviewRow k="Expected" v={`${fmtAmount(plan.netExpectedOut, toMeta.decimals, 4)} ${toMeta.symbol}`} />
          <PreviewRow
            k="You receive at least"
            v={`${fmtAmount(plan.minOut, toMeta.decimals, 4)} ${toMeta.symbol}`}
          />
          {/* Both bounds, stated, because they fail differently: below the floor nothing moves at all,
              and a crossed price limit reverts the swap rather than executing it badly. */}
          <p className="pt-1 text-[11.5px] leading-snug text-tx3">
            If the pool cannot deliver that, the transaction reverts and nothing moves. Anything above it stays
            in the Manager as idle.
          </p>
        </div>
      )}

      {heavy && (
        <Notice tone="warn">
          This is a large trade for that pool — the Manager is a liquidity provider in it, so a conversion this
          size moves the price of its own position. Consider splitting it.
        </Notice>
      )}
      {parseError && <Notice tone="danger">Enter a valid amount.</Notice>}
      {error && !parseError && <Notice tone="danger">{error}</Notice>}
      {hook.error && <Notice tone="danger">{friendlyError(hook.error)}</Notice>}
      {hook.reverted && !hook.error && <RevertNotice what="the conversion" />}

      <button
        className="btn-accent w-full"
        disabled={!canSubmit}
        onClick={() => {
          if (!plan) return;
          track("swap_idle", { chain_id: chainId, fee_bps: plan.feeBps });
          hook.withdraw(plan.params);
        }}
      >
        {hook.isPending ? "Confirm in wallet…" : hook.isConfirming ? "Converting…" : "Convert"}
      </button>

      <details className="text-[11.5px] text-tx3">
        <summary className="cursor-pointer">Advanced</summary>
        <label className="mt-2 flex items-center gap-2">
          Price limit (bps off the live price)
          <input
            className="num w-[70px] rounded-[8px] border border-line2 bg-bg px-1.5 py-1 outline-none"
            value={slippageBps}
            onChange={(e) => setSlippageBps(Math.max(1, Math.min(1000, Number(e.target.value) || 0)))}
            aria-label="Price limit in basis points"
          />
        </label>
        <p className="mt-1 leading-snug">
          The default suits stable pairs. A volatile pair needs more room — a crossed limit reverts the swap,
          which is a loud, free failure rather than a bad fill.
        </p>
      </details>
    </div>
  );
}
