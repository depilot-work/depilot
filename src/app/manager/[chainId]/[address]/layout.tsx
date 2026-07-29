import type { Metadata } from "next";
import { getManagerMeta } from "@/lib/server/managerMeta";
import { ChainMismatchNotice } from "@/components/ChainMismatchNotice";
import { shortAddr } from "@/lib/format";
import { SITE_URL } from "@config/app";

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
export default async function ManagerInstanceLayout(props: {
  children: React.ReactNode;
  params: Promise<{ chainId: string }>;
}) {
  const { chainId } = await props.params;
  return (
    <div className="space-y-4">
      <ChainMismatchNotice chainId={Number(chainId)} />
      {props.children}
    </div>
  );
}
