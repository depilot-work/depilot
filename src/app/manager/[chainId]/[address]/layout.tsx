import type { Metadata } from "next";
import { getManagerMeta, shortAddress } from "@/lib/server/managerMeta";
import { SITE_URL } from "@config/app";

// Per-manager metadata (title + share card). Overrides the generic /manager title and the root OG
// image with this manager's on-chain name and a manager-specific card (see opengraph-image.tsx).
// Still noindex — these are per-user views, but they should preview richly when shared.
export async function generateMetadata({
  params,
}: {
  params: { chainId: string; address: string };
}): Promise<Metadata> {
  const chainId = Number(params.chainId);
  const meta = await getManagerMeta(chainId, params.address);
  const name = meta.name || "Manager";
  const short = shortAddress(params.address);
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

export default function ManagerInstanceLayout({ children }: { children: React.ReactNode }) {
  return children;
}
