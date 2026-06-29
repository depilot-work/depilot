import type { Metadata } from "next";

// Per-user tool surface — no indexable content.
export const metadata: Metadata = { title: "Create manager", robots: { index: false, follow: true } };

export default function CreateLayout({ children }: { children: React.ReactNode }) {
  return children;
}
