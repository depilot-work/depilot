"use client";

import { useEffect, useState, use } from "react";
import { BackLink } from "@/components/BackLink";
import { formatUnits, parseUnits, type Address } from "viem";
import { useAccount } from "wagmi";

import { useManagerInfo } from "@/hooks/useManagerInfo";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { useManagedBalances } from "@/hooks/useManagedBalances";
import { useDeposit } from "@/hooks/useDeposit";
import { ManagerNav } from "@/components/ManagerNav";
import { TokenIcon } from "@/components/TokenIcon";
import { Notice } from "@/components/ui/Notice";
import { useToast } from "@/components/ui/Toast";
import { fmtAmount } from "@/lib/format";
import { friendlyError } from "@/lib/errors";
import { ReceiptUnknownNotice, RevertNotice } from "@/components/ui/RevertNotice";
import { CHAIN_BY_ID } from "@config/chains";
import { track } from "@/lib/analytics";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";

export default function DepositPage(props: { params: Promise<{ chainId: string; address: string }> }) {
  const params = use(props.params);
  const chainId = Number(params.chainId);
  const manager = params.address as Address;
  const base = `/manager/${chainId}/${manager}`;
  const { address: owner } = useAccount();
  const toast = useToast();

  const { data: info } = useManagerInfo(manager, chainId);
  const stables = info?.managedStables;
  const { get: meta } = useTokenMetas(stables, chainId);
  const { get: balanceOf, isLoading: balLoading, refetch } = useManagedBalances(owner, stables, chainId);
  const { deposit, hash, isPending, isConfirming, isConfirmed, error, reverted, receiptError, reset } = useDeposit(
    manager,
    chainId,
  );
  const explorer = CHAIN_BY_ID[chainId]?.blockExplorers?.default?.url;

  const [selected, setSelected] = useState<Address | undefined>();
  const [amount, setAmount] = useState("");

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- default-select the first stable once the managed list loads
    if (!selected && stables?.length) setSelected(stables[0]);
  }, [stables, selected]);

  useOnConfirmed(isConfirmed, () => {
    track("deposit", {
      chain_id: chainId,
      token: selected ? meta(selected).symbol : undefined,
      usd_total: Number(amount) || undefined,
    });
    toast("Deposit confirmed");
    setAmount("");
    refetch();
    reset();
  });

  const m = selected ? meta(selected) : undefined;
  const bal = selected ? balanceOf(selected) : 0n;
  let parsed = 0n;
  let parseError = false;
  if (amount && m) {
    try {
      parsed = parseUnits(amount, m.decimals);
    } catch {
      parseError = true;
    }
  }
  const overBalance = parsed > bal;
  const canSubmit = !!owner && !!selected && parsed > 0n && !parseError && !overBalance && !isPending && !isConfirming;

  return (
    <div className="space-y-6">
      <BackLink />
      <ManagerNav base={base} />

      <div className="mx-auto max-w-[520px] space-y-4">
        <div>
          <h1 className="font-display text-[20px] font-semibold">Deposit funds</h1>
          <p className="mt-1 text-[13px] text-tx2">
            Moves stablecoins onto the Manager (plain transfer, no approval). Funds stay non-custodial and idle until
            you allocate them.
          </p>
        </div>

        {!owner ? (
          <Notice title="Connect a wallet">Connect a wallet to deposit.</Notice>
        ) : !stables?.length ? (
          <Notice>No managed stablecoins on this manager.</Notice>
        ) : (
          <div className="card space-y-4 p-5">
            <div className="rounded-[12px] border border-line2 bg-bg p-3.5">
              <div className="mb-2 flex items-center justify-between text-[11.5px] text-tx3">
                <span>Amount</span>
                <span className="num">
                  Balance: {balLoading ? "…" : m ? `${fmtAmount(bal, m.decimals, 4)} ${m.symbol}` : "—"}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  className="num min-w-0 flex-1 bg-transparent text-[22px] outline-none placeholder:text-tx3"
                  placeholder="0.00"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
                {m && bal > 0n && (
                  <button className="btn px-2.5 py-1.5 text-[11px]" onClick={() => setAmount(formatUnits(bal, m.decimals))}>
                    MAX
                  </button>
                )}
                <select
                  className="btn num cursor-pointer py-1.5"
                  value={selected ?? ""}
                  onChange={(e) => setSelected(e.target.value as Address)}
                >
                  {stables.map((c) => (
                    <option key={c} value={c}>
                      {meta(c).symbol}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {selected && m && (
              <div className="flex items-center gap-2 px-1 text-[12px] text-tx3">
                <TokenIcon address={selected} symbol={m.symbol} chainId={chainId} size={18} />
                Depositing {m.symbol} to the Manager balance.
              </div>
            )}

            {parseError && <Notice tone="danger">Enter a valid amount.</Notice>}
            {overBalance && !parseError && <Notice tone="danger">Amount exceeds your wallet balance.</Notice>}
            {error && <Notice tone="danger">{friendlyError(error)}</Notice>}
            {reverted && !error && <RevertNotice what="the deposit" hash={hash} explorer={explorer} />}
            {receiptError && !error && <ReceiptUnknownNotice hash={hash} explorer={explorer} />}

            <button className="btn-accent w-full" disabled={!canSubmit} onClick={() => selected && deposit(selected, parsed)}>
              {isPending ? "Confirm in wallet…" : isConfirming ? "Depositing…" : "Deposit"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

