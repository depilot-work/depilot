import type { Metadata } from "next";

// Per-position data view — no indexable content.
export const metadata: Metadata = { title: "Position", robots: { index: false, follow: true } };

export default function PositionLayout({ children }: { children: React.ReactNode }) {
  return children;
}
