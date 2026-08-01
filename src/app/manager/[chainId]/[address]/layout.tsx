import type { Metadata } from "next";
import { getManagerMeta } from "@/lib/server/managerMeta";
import { ChainMismatchNotice } from "@/components/ChainMismatchNotice";
import { BackLink } from "@/components/BackLink";
import { Notice } from "@/components/ui/Notice";
import { isChainDeployed } from "@/lib/contracts";
import { shortAddr } from "@/lib/format";
import { APP_NAME, SITE_URL } from "@config/app";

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
  const name = meta.name || "Manager";
  const short = shortAddr(params.address);
  const title = `${name} · ${short}`;
  const description = `${name} — a stablecoin LP manager on ${meta.chainName ?? "Uniswap v4"}, earning auto-compounding fees via unisafe.`;
  const url = `${SITE_URL}/manager/${chainId}/${params.address}`;

  return {
    title,
    description,
    robots: { index: false, follow: true },
    openGraph: { type: "website", url, title, description },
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
  params: Promise<{ chainId: string }>;
}) {
  const { chainId } = await props.params;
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
      <ChainMismatchNotice chainId={id} />
      {props.children}
    </div>
  );
}
