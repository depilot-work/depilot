"use client";

import { useEffect, useState } from "react";
import type { Address } from "viem";
import { Modal } from "@/components/ui/Modal";
import { TxFeedback, type TxFeedbackStatus } from "@/components/ui/TxFeedback";
import { fmtAmount, fmtUsd, stableToUsd } from "@/lib/format";
import { valueUsd } from "@/lib/pricing/usd";
import type { PositionView } from "@/lib/types";
import { DEFAULT_STABLE_FLOOR_BPS } from "@/lib/planner/constants";

type Mode = "collect" | "reinvest";

// Claim popup: "Collect fees" opens this instead of firing a tx directly. A toggle picks between
// harvesting fees to the manager balance (claimFees) and compounding them back into the position
// (reinvest) — no separate reinvest button. The price-tolerance field (reinvest minLiquidity floor) is
// Advanced-only; retail uses DEFAULT_STABLE_FLOOR_BPS — tight on purpose, since for the owner that floor
// is the reinvest's only price guard (constants.ts).
//
// The write's outcome is drawn HERE, not on the page: the popup is a full-screen overlay, and the
// page's error line sat underneath it — a rejection in the wallet or a mined revert was invisible for
// as long as the popup stayed open, which is exactly while the user is deciding to try again (audit
// U3). The popup stays open on anything but success, so this is where the answer has to be.
export function ClaimFeesModal({
  open,
  onClose,
  position,
  get,
  price,
  protocolFeeBps,
  advanced,
  tx,
  what,
  chainId,
  onConfirm,
  canReinvest = true,
}: {
  open: boolean;
  onClose: () => void;
  position: PositionView | null;
  get: (a: Address) => { symbol: string; decimals: number };
  price?: (a: Address) => number | undefined; // real USD; $1-par fallback
  protocolFeeBps: number;
  advanced: boolean;
  /** The fee write's status — pending/confirming for the button, the rest for `TxFeedback`. */
  tx: TxFeedbackStatus & { isPending: boolean; isConfirming: boolean; isSimulating?: boolean };
  /** What did not happen if it reverted: "collecting fees" or "the reinvest". */
  what: string;
  chainId: number;
  onConfirm: (mode: Mode, slippageBps: number) => void;
  canReinvest?: boolean; // Volatile has no reinvest — hide the toggle, collect only
}) {
  const [mode, setMode] = useState<Mode>("collect");
  const [slippage, setSlippage] = useState(String(DEFAULT_STABLE_FLOOR_BPS));

  // Reset to defaults each time the popup (re)opens.
  /* eslint-disable react-hooks/set-state-in-effect -- resetting the form when the modal reopens is the effect's purpose */
  useEffect(() => {
    if (open) {
      setMode("collect");
      setSlippage(String(DEFAULT_STABLE_FLOOR_BPS));
    }
  }, [open]);
  /* eslint-enable react-hooks/set-state-in-effect */

  if (!position) return null;

  const busy = tx.isPending || tx.isConfirming;

  const t0 = get(position.key.currency0);
  const t1 = get(position.key.currency1);
  const usd = (raw: bigint, token: Address, decimals: number): number => {
    const px = price?.(token);
    return px !== undefined ? valueUsd(raw, decimals, px) : stableToUsd(raw, decimals);
  };
  const feesUsd = usd(position.fees0, position.key.currency0, t0.decimals) + usd(position.fees1, position.key.currency1, t1.decimals);
  const noFees = position.fees0 === 0n && position.fees1 === 0n;

  const slippageBps = Number.parseInt(slippage, 10);
  const slippageValid = Number.isFinite(slippageBps) && slippageBps >= 0 && slippageBps <= 10_000;
  // The cut is the same arithmetic the Earned figure on the card uses, and it belongs on screen for
  // the same reason: telling the reader a gross number and a percentage separately asks them to
  // multiply two numbers in their head at the moment they are deciding whether to press the button.
  const keepPct = (10_000 - protocolFeeBps) / 100;
  const protocolFeeUsd = (feesUsd * protocolFeeBps) / 10_000;
  const netUsd = feesUsd - protocolFeeUsd;

  const confirmDisabled = busy || noFees || (mode === "reinvest" && !slippageValid);

  return (
    <Modal open={open} onClose={onClose}>
      <div className="flex items-center justify-between border-b border-line px-6 py-4">
        <h2 className="font-display text-[17px] font-semibold">Collect fees</h2>
        <button onClick={onClose} className="text-[20px] text-tx3 hover:text-tx" aria-label="Close">
          ×
        </button>
      </div>

      <div className="space-y-4 p-6">
        {/* unclaimed fees */}
        <div className="rounded-[12px] border border-line bg-bg px-4 py-3.5">
          <div className="mb-2 text-[11px] text-tx3">Unclaimed fees</div>
          <div className="num font-display text-[20px] font-semibold">{fmtUsd(feesUsd)}</div>
          <div className="num mt-1 text-[12px] text-tx3">
            {fmtAmount(position.fees0, t0.decimals, 4)} {t0.symbol} + {fmtAmount(position.fees1, t1.decimals, 4)} {t1.symbol}
          </div>
          {protocolFeeBps > 0 && (
            <div className="mt-3 space-y-1 border-t border-line pt-2.5 text-[11.5px]">
              <div className="flex items-baseline justify-between text-tx3">
                <span>Protocol fee ({100 - keepPct}%)</span>
                <span className="num tabular-nums">−{fmtUsd(protocolFeeUsd)}</span>
              </div>
              <div className="flex items-baseline justify-between font-semibold text-tx2">
                <span>{mode === "collect" ? "You receive" : "Compounded back"}</span>
                <span className="num tabular-nums">{fmtUsd(netUsd)}</span>
              </div>
            </div>
          )}
        </div>

        {/* mode toggle — hidden when the product has no reinvest (Volatile) */}
        {canReinvest && (
        <div className="flex rounded-[11px] border border-line2 bg-bg p-1 text-[12.5px] font-semibold">
          {(["collect", "reinvest"] as Mode[]).map((m) => (
            <button
              key={m}
              onClick={() => setMode(m)}
              className={`flex-1 rounded-[8px] px-3 py-1.5 transition ${mode === m ? "bg-s3 text-tx" : "text-tx3 hover:text-tx"}`}
            >
              {m === "collect" ? "Collect to balance" : "Reinvest"}
            </button>
          ))}
        </div>
        )}

        <p className="text-[12px] text-tx3">
          {mode === "collect"
            ? "Harvest fees to the manager's idle balance."
            : "Compound the fees back into this position."}
        </p>

        {mode === "reinvest" && advanced && (
          <div className="space-y-1.5">
            <label className="text-[12.5px] font-semibold text-tx2">Price tolerance (bps)</label>
            <input
              inputMode="numeric"
              className="w-full rounded-[11px] border border-line2 bg-bg px-3 py-2.5 text-[14px] outline-none placeholder:text-tx3"
              value={slippage}
              onChange={(e) => setSlippage(e.target.value)}
              placeholder={String(DEFAULT_STABLE_FLOOR_BPS)}
            />
            {!slippageValid && <div className="text-[11.5px] text-danger">Enter 0–10000 bps.</div>}
          </div>
        )}

        <TxFeedback status={tx} what={what} chainId={chainId} />

        <div className="flex justify-end pt-1">
          <button
            className="btn-accent"
            disabled={confirmDisabled}
            onClick={() => onConfirm(mode, slippageValid ? slippageBps : DEFAULT_STABLE_FLOOR_BPS)}
          >
            {/* Different waits: the simulation, the wallet has not signed yet, or the chain has not mined
                yet. One label for both told a user staring at a confirmed wallet prompt to confirm it
                again. */}
            {tx.isSimulating
              ? "Checking…"
              : tx.isPending
                ? "Confirm in wallet…"
                : tx.isConfirming
                  ? mode === "collect"
                    ? "Collecting…"
                    : "Reinvesting…"
                  : mode === "collect"
                    ? "Collect fees"
                    : "Reinvest"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
