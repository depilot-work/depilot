"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

// A header button of the marketing pages that knows it is the current page (task_223). The only reason
// this is a client component: the header renders once in the shared layout, so the page it sits on is
// known only from the path. `usePathname` costs nothing the router does not already ship.
export function MarketingNavLink({ href, label, icon }: { href: string; label: string; icon: ReactNode }) {
  const active = usePathname() === href;
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      aria-label={label}
      title={label}
      className={`inline-flex h-10 items-center gap-1.5 rounded-[11px] border px-2.5 text-[13px] font-semibold transition sm:px-3.5 ${
        active
          ? "border-accent-line bg-accent-soft text-accent"
          : "border-line2 bg-s1 text-tx2 hover:border-accent-line hover:text-tx"
      }`}
    >
      <span className={active ? "text-accent" : "text-accent/80"}>{icon}</span>
      {/* Label from sm up; on a phone the icon carries it (aria-label/title above) — brand, two labelled
          buttons and "Open the app" do not fit 430 px. */}
      <span className="hidden sm:inline">{label}</span>
    </Link>
  );
}
