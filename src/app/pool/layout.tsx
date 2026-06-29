import type { Metadata } from "next";

// Per-pool data view — no indexable content.
export const metadata: Metadata = { title: "Pool", robots: { index: false, follow: true } };

export default function PoolLayout({ children }: { children: React.ReactNode }) {
  return children;
}
