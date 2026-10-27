import type { Metadata } from "next";

// Wallet-gated tool surface — not indexable. Deliberately noindex rather than robots-disallowed, so a
// crawler can actually read this header (see src/app/robots.ts).
export const metadata: Metadata = { title: "App", robots: { index: false, follow: true } };

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return children;
}
