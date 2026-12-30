import type { Metadata } from "next";
import { getManagerMeta } from "@/lib/server/managerMeta";
import { Suspense } from "react";
import type { Address } from "viem";
import { ChainMismatchNotice } from "@/components/ChainMismatchNotice";
import { FollowManagerChain } from "@/components/FollowManagerChain";
import { ManagerStrategyBanner } from "@/components/strategies/ManagerStrategyBanner";
import { BackLink } from "@/components/BackLink";
import { Notice } from "@/components/ui/Notice";
import { isChainDeployed } from "@/lib/contracts";
import { shortAddr } from "@/lib/format";
import { APP_NAME, APP_URL } from "@config/app";

// Per-manager metadata (title + share card). Overrides the generic /manager title and the root OG
// image with this manager's on-chain name and a manager-specific card (see opengraph-image.tsx).
// Still noindex — these are per-user views, but they should preview richly when shared.
export async function generateMetadata(
  props: {
    params: Promise<{ chainId: string; address: string }>;
  }
): Promise<Metadata> {
  const params = await props.params;
  const chainId = Number(params.chainId);
  const meta = await getManagerMeta(chainId, params.address);
  const url = `${APP_URL}/manager/${chainId}/${params.address}`;
  return managerMetadata({ name: meta.name, chainName: meta.chainName, address: params.address, url });
}

/**
 * The share card's words, as a pure function so a test can hold them to account. The asset class
 * is NOT in the template: the manager's own name already says Stable or Volatile, and the copy that
 * hard-wired "a stablecoin LP manager" here called every volatile manager a stablecoin one for 48
 * days after Volatile shipped (task_113). A third kind of manager must not need a third edit.
 */
export function managerMetadata(m: { name?: string | null; chainName?: string | null; address: string; url: string }): Metadata {
  const name = m.name || "Manager";
  const title = `${name} · ${shortAddr(m.address)}`;
  const where = m.chainName ? ` on ${m.chainName}` : "";
  const description = `${name} — an NFT-owned Uniswap v4 LP manager${where}, earning Uniswap v4 trading fees via Depilot.`;
  return {
    title,
    description,
    robots: { index: false, follow: true },
    openGraph: { type: "website", url: m.url, title, description },
    twitter: { card: "summary_large_image", title, description },
  };
}

// The mismatch notice lives here rather than on the portfolio page so it also covers deposit,
// allocate, withdraw and operators — the sub-pages that actually write.
//
// So does the "not deployed on this chain" guard. All five pages carried a byte-identical copy of it
// (still naming the product "StableLP", which it has not been since Volatile shipped), and it is a
// property of the chain segment, not of any one page — which is what a layout is for.
export default async function ManagerInstanceLayout(props: {
  children: React.ReactNode;
  params: Promise<{ chainId: string; address: string }>;
}) {
  const { chainId, address } = await props.params;
  const id = Number(chainId);

  if (!isChainDeployed(id)) {
    return (
      <div className="space-y-5">
        <BackLink />
        <Notice tone="warn" title={`${APP_NAME} isn't on this network`}>Switch to a supported chain.</Notice>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <FollowManagerChain chainId={id} />
      <ChainMismatchNotice chainId={id} />
      {/* ?strategy=<slug> (task_227) — reads the search params, so it sits in its own Suspense boundary. */}
      <Suspense fallback={null}>
        <ManagerStrategyBanner chainId={id} manager={address as Address} />
      </Suspense>
      {props.children}
    </div>
  );
}
