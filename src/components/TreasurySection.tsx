import type { Address } from "viem";
import { deploymentAddresses } from "@/lib/contracts";
import { CHAIN_BY_ID } from "@config/chains";
import { fmtBps, shortAddr, explorerAddrUrl } from "@/lib/format";
import { CopyButton } from "@/components/CopyButton";

// `PROTOCOL_FEE_BPS` is a contract constant (uniswap-smart-wallet BaseLPManager.sol:56).
const PROTOCOL_FEE_BPS = 1000;

// Landing "Protocol Treasury" block, rendered on the server from the deployment record (task_178): it
// used to read PROTOCOL_TREASURY() / PROTOCOL_FEE_BPS() off the impl through wagmi, which put the
// wallet stack and the manager ABIs on the landing page. The treasury is immutable on the impl and is
// the chain's FeeRedeemer (checked on all five chains 2026-10-27), so `deployments.json` already has
// it. The landing has no network picker any more, so it shows Ethereum's.
export function TreasurySection() {
  const chainId = 1;
  const treasury = deploymentAddresses(chainId).feeRedeemer as Address | undefined;
  const explorer = CHAIN_BY_ID[chainId]?.blockExplorers?.default?.url;
  const feeBps = PROTOCOL_FEE_BPS;
  const url = treasury ? explorerAddrUrl(explorer, treasury) : undefined;

  return (
    <section id="treasury" className="scroll-mt-24">
      <div className="mb-3 text-[11px] font-bold uppercase tracking-[.12em] text-accent">Treasury</div>
      <h2 className="mb-5 font-display text-[20px] font-semibold">Protocol Treasury</h2>

      <div className="rounded-[14px] border border-line bg-s1 p-5">
        <p className="text-[13px] leading-relaxed text-tx2">
          The {fmtBps(feeBps)} protocol fee — taken only from the trading fees you earn, never from your
          principal — accrues to the protocol Treasury. The remaining {fmtBps(10000 - feeBps)} stays in your
          Manager.
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <span className="text-[12px] text-tx3">Treasury address</span>
          {treasury ? (
            <>
              <span className="num text-[13px] text-tx">{shortAddr(treasury)}</span>
              <CopyButton value={treasury} />
              {url && (
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ml-1 text-[12.5px] font-semibold text-accent hover:underline"
                >
                  View on explorer ↗
                </a>
              )}
            </>
          ) : (
            <span className="text-[12.5px] text-tx3">—</span>
          )}
        </div>
      </div>
    </section>
  );
}
