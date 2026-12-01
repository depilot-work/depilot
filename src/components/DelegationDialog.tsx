"use client";

import type { Address } from "viem";
import { CHAIN_BY_ID } from "@config/chains";
import { Modal } from "@/components/ui/Modal";
import { explorerAddrUrl, shortAddr } from "@/lib/format";
import { knownDelegate, REVOKE_LINKS, type ChainDelegation, type WalletKind } from "@/lib/delegation7702";

// The address menu's "EIP-7702 delegation" popup (task_253): per chain, whether the connected address is
// delegated and to what, and how to remove it. The site cannot remove it itself — no wallet lets a dApp
// sign a 7702 authorization (see lib/delegation7702.ts) — so it says so, and leads to the wallet's switch.
// Props only, like AccountMenu: tested without a wallet.

const chainName = (id: number) => CHAIN_BY_ID[id]?.name ?? `Chain ${id}`;

function Steps({ wallet, unknown }: { wallet: WalletKind; unknown: boolean }) {
  const link = "text-accent underline underline-offset-2";
  return (
    <div className="space-y-2.5 text-[13px] leading-relaxed text-tx2">
      {unknown && (
        <p className="rounded-[10px] border border-warn/30 bg-warn/[.06] px-3 py-2 text-tx">
          <strong className="text-warn">Did not set this up yourself?</strong> Move your assets to a new address first, then
          remove the delegation. Removing it costs gas, and an unknown delegate can forward any ETH sent to this address
          the moment it arrives.
        </p>
      )}
      {wallet === "metamask" ? (
        <ol className="list-decimal space-y-1 pl-5">
          <li>In MetaMask open the account menu → ⋮ next to this account → <strong className="text-tx">Account details</strong>.</li>
          <li>
            Under <strong className="text-tx">Smart account</strong>, turn it off on each network listed above, and confirm the
            transaction.
          </li>
          <li>
            If MetaMask does not list that network or the delegate is not MetaMask&apos;s, use Rabby with the same key.{" "}
            <a className={link} href={REVOKE_LINKS.metamask} target="_blank" rel="noopener noreferrer">
              MetaMask guide ↗
            </a>
          </li>
        </ol>
      ) : wallet === "rabby" ? (
        <ol className="list-decimal space-y-1 pl-5">
          <li>
            In Rabby open <strong className="text-tx">Approvals</strong>, sort by assets (on mobile: Approvals →{" "}
            <strong className="text-tx">EIP-7702</strong>).
          </li>
          <li>Revoke the delegation on each network listed above and confirm the transaction.</li>
          <li>
            <a className={link} href={REVOKE_LINKS.rabby} target="_blank" rel="noopener noreferrer">
              Rabby guide ↗
            </a>
          </li>
        </ol>
      ) : (
        <p>
          Open your wallet&apos;s account or smart-account settings and switch it back to a standard account on each network
          listed above. If your wallet has no such switch, import the same key into MetaMask or Rabby and remove it
          there.
        </p>
      )}
      <p>
        To see every delegation of this address, open{" "}
        <a className={link} href={REVOKE_LINKS.revokeCash} target="_blank" rel="noopener noreferrer">
          revoke.cash ↗
        </a>{" "}
        (Delegations). Then press <strong className="text-tx">Check again</strong> here.
      </p>
    </div>
  );
}

export function DelegationDialog({
  open,
  onClose,
  address,
  delegations,
  loading,
  wallet,
  onRecheck,
}: {
  open: boolean;
  onClose: () => void;
  address: Address;
  delegations: ChainDelegation[] | undefined;
  loading: boolean;
  wallet: WalletKind;
  onRecheck: () => void;
}) {
  const delegated = (delegations ?? []).filter((d) => d.delegate);
  const unknown = delegated.some((d) => !knownDelegate(d.delegate!));
  // task_279: networks whose check failed — a delegation there would not show, so never call them plain.
  const failed = (delegations ?? []).filter((d) => d.error);
  const unchecked = failed.length > 0 && (
    <p className="text-[13px] text-tx2">
      {`Could not check ${failed.map((d) => chainName(d.chainId)).join(", ")}. Check again before trusting this address — a delegation there would not show.`}
    </p>
  );

  return (
    <Modal open={open} onClose={onClose}>
      <div className="space-y-4 p-5 sm:p-6" role="dialog" aria-labelledby="delegation-title">
        <div>
          <div id="delegation-title" className="text-[16px] font-semibold">
            EIP-7702 delegation
          </div>
          <p className="mt-1.5 text-[13px] leading-relaxed text-tx2">
            A delegated address runs a contract&apos;s code: what that contract allows happens on{" "}
            <span className="num text-tx">{shortAddr(address)}</span> — batched calls and gas sponsoring in a wallet&apos;s smart
            account, or, from a phishing signature, forwarding everything that arrives. One signature can delegate it on every
            network at once, so all of them are checked.
          </p>
        </div>

        <ul className="divide-y divide-line rounded-[12px] border border-line" aria-label="Delegation by network">
          {loading && !delegations ? (
            <li className="px-3.5 py-3 text-[13px] text-tx3">Checking…</li>
          ) : (
            (delegations ?? []).map((d) => {
              const k = d.delegate ? knownDelegate(d.delegate) : null;
              const explorer = CHAIN_BY_ID[d.chainId]?.blockExplorers?.default?.url;
              const href = d.delegate ? explorerAddrUrl(explorer, d.delegate) : undefined;
              return (
                <li key={d.chainId} data-chain={d.chainId} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-[13px]">
                  <span className="shrink-0">{chainName(d.chainId)}</span>
                  {d.error ? (
                    <span className="text-tx3">Could not check</span>
                  ) : !d.delegate ? (
                    <span className="text-tx3">Not delegated</span>
                  ) : (
                    <span className="min-w-0 text-right">
                      <span className={k ? "text-tx" : "font-semibold text-warn"}>{k ? k.name : "Unknown contract — check it"}</span>
                      <br />
                      {href ? (
                        <a href={href} target="_blank" rel="noopener noreferrer" className="num text-[12px] text-tx2 underline underline-offset-2">
                          {shortAddr(d.delegate)} ↗
                        </a>
                      ) : (
                        <span className="num text-[12px] text-tx2">{shortAddr(d.delegate)}</span>
                      )}
                    </span>
                  )}
                </li>
              );
            })
          )}
        </ul>

        {delegated.length > 0 ? (
          <>
            <div>
              <div className="text-[13.5px] font-semibold">How to remove it</div>
              <p className="mt-1 text-[12.5px] leading-relaxed text-tx3">
                Only your wallet can remove a delegation: it signs a new authorization to the zero address. No wallet lets a site
                ask for that signature today, so unisafe does not offer a button that could not work.
              </p>
            </div>
            <Steps wallet={wallet} unknown={unknown} />
            {unchecked}
          </>
        ) : unchecked ? (
          unchecked
        ) : (
          delegations && <p className="text-[13px] text-tx2">This address is a plain account on every network checked. Nothing to remove.</p>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn" onClick={onRecheck} disabled={loading}>
            {loading ? "Checking…" : "Check again"}
          </button>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </Modal>
  );
}
