import type { Address } from "viem";
import { CHAIN_BY_ID } from "@config/chains";
import { deploymentAddresses } from "@/lib/contracts";
import { explorerAddrUrl, fmtBps, shortAddr } from "@/lib/format";
import { CopyButton } from "@/components/CopyButton";

// `PROTOCOL_FEE_BPS` is a contract constant (uniswap-smart-wallet BaseLPManager.sol:56).
const PROTOCOL_FEE_BPS = 1000;

// The production networks, in the landing's order. The testnet in deployments.json (1301) is left out by
// its `testnet` flag, the same flag the health checks use to tell a testnet apart.
export const TREASURY_CHAIN_IDS = [1, 130, 42161, 8453];
// The landing's short names ("Arbitrum", not viem's "Arbitrum One").
const SHORT_NAME: Record<number, string> = { 1: "Ethereum", 130: "Unichain", 42161: "Arbitrum", 8453: "Base" };

// "Protocol Treasury" in the site footer (task_250), on every page. Until then it was a section at the
// bottom of the landing that showed Ethereum's address only — and every network has its own: the
// treasury is the chain's FeeRedeemer, immutable on the impl, so it comes from deployments.json and the
// block renders on the server with nothing fetched. What has accrued is not shown: it sits as ERC-6909
// claims in the PoolManager, not as a balance anyone could read off an explorer.
export function TreasuryFooter({ chainIds = TREASURY_CHAIN_IDS }: { chainIds?: number[] }) {
  const rows = chainIds
    .filter((id) => !(CHAIN_BY_ID[id] as { testnet?: boolean } | undefined)?.testnet)
    .map((id) => {
      const chain = CHAIN_BY_ID[id];
      const address = deploymentAddresses(id).feeRedeemer as Address | undefined;
      return {
        id,
        name: SHORT_NAME[id] ?? chain?.name ?? `Chain ${id}`,
        address,
        url: address ? explorerAddrUrl(chain?.blockExplorers?.default?.url, address) : undefined,
      };
    });

  return (
    <section id="treasury" aria-labelledby="footer-treasury" className="min-w-0 scroll-mt-24">
      <h2 id="footer-treasury" className="text-[11px] font-bold uppercase tracking-[.12em] text-tx3">
        Protocol Treasury
      </h2>
      <p className="mt-2 text-[12px] leading-relaxed text-tx3">
        {fmtBps(PROTOCOL_FEE_BPS)} of the trading fees a Manager earns — never its principal — goes to the
        protocol Treasury, the FeeRedeemer contract of each network.
      </p>
      <ul className="mt-2.5 space-y-1.5">
        {rows.map((r) => (
          <li key={r.id} className="flex items-center gap-2 text-[12px]">
            <span className="w-[76px] flex-none text-tx2">{r.name}</span>
            {r.address ? (
              <>
                {r.url ? (
                  <a
                    href={r.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={`${r.address} on the ${r.name} explorer`}
                    className="num text-tx2 hover:text-accent"
                  >
                    {shortAddr(r.address)} ↗
                  </a>
                ) : (
                  <span className="num text-tx2" title={r.address}>
                    {shortAddr(r.address)}
                  </span>
                )}
                <CopyButton value={r.address} title={`Copy the ${r.name} Treasury address`} />
              </>
            ) : (
              <span className="text-tx3">—</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
