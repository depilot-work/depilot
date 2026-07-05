import type { Metadata } from "next";

// Wallet-gated tool surface — not indexable (mirrors /create).
export const metadata: Metadata = { title: "App", robots: { index: false, follow: true } };

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return children;
}
