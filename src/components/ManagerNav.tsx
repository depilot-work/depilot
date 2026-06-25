"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

// Tabs across a manager's sub-pages. Allocate/Withdraw/Operators land in later stages.
export function ManagerNav({ base }: { base: string }) {
  const pathname = usePathname();
  const tabs: { label: string; href: string; disabled?: boolean }[] = [
    { label: "Portfolio", href: base },
    { label: "Deposit", href: `${base}/deposit` },
    { label: "Allocate", href: `${base}/allocate`, disabled: true },
    { label: "Withdraw", href: `${base}/withdraw`, disabled: true },
    { label: "Operators", href: `${base}/operators`, disabled: true },
  ];
  return (
    <nav className="flex gap-1 border-b border-border text-sm">
      {tabs.map((t) => {
        const active = pathname === t.href;
        if (t.disabled) {
          return (
            <span key={t.label} className="cursor-not-allowed px-3 py-2 text-muted/40" title="coming soon">
              {t.label}
            </span>
          );
        }
        return (
          <Link
            key={t.label}
            href={t.href}
            className={`px-3 py-2 ${active ? "border-b-2 border-accent text-fg" : "text-muted hover:text-fg"}`}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
