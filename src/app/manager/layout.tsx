import type { Metadata } from "next";

// Per-user manager dashboard — no indexable content.
export const metadata: Metadata = { title: "Manager", robots: { index: false, follow: true } };

export default function ManagerLayout({ children }: { children: React.ReactNode }) {
  return children;
}
