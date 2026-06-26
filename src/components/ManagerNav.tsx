"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMode } from "@/mode/ModeProvider";

// Tabs across a manager's sub-pages. The Retail/Advanced toggle lives here (moved out of the header).
export function ManagerNav({ base }: { base: string }) {
  const pathname = usePathname();
  const { mode, toggle } = useMode();
  const tabs: { label: string; href: string; disabled?: boolean }[] = [
    { label: "Portfolio", href: base },
    { label: "Deposit", href: `${base}/deposit` },
    { label: "Allocate", href: `${base}/allocate` },
    { label: "Withdraw", href: `${base}/withdraw` },
    { label: "Operators", href: `${base}/operators` },
  ];
  return (
    <nav className="flex items-center justify-between gap-1 border-b border-border text-sm">
      <div className="flex gap-1">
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
      </div>
      <button onClick={toggle} className="btn mb-1 text-xs" title="Toggle Retail / Advanced view">
        {mode === "advanced" ? "Advanced" : "Retail"}
      </button>
    </nav>
  );
}
