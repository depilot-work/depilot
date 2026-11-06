"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { parseStrategyParam } from "@/lib/strategyTemplate";
import { ModeSwitch } from "@/components/ModeSwitch";

// Manager sub-page tabs (underline-active) + the Lite/Advanced mode switch.
export function ManagerNav({ base }: { base: string }) {
  const pathname = usePathname();
  // A visit that follows a strategy (task_227) keeps it from tab to tab: Deposit, then Allocate.
  const slug = parseStrategyParam(useSearchParams().get("strategy"));
  const q = slug ? `?strategy=${slug}` : "";
  const tabs = [
    { label: "Portfolio", href: base },
    { label: "Deposit", href: `${base}/deposit` },
    { label: "Allocate", href: `${base}/allocate` },
    { label: "Withdraw", href: `${base}/withdraw` },
    { label: "Operators", href: `${base}/operators` },
  ];
  return (
    <nav className="flex items-center justify-between gap-2 border-b border-line">
      <div className="flex gap-1">
        {tabs.map((t) => {
          const active = pathname === t.href;
          return (
            <Link
              key={t.label}
              href={`${t.href}${q}`}
              className={`-mb-px border-b-2 px-3.5 py-2.5 text-[13.5px] font-semibold transition ${
                active ? "border-accent text-tx" : "border-transparent text-tx2 hover:text-tx"
              }`}
            >
              {t.label}
            </Link>
          );
        })}
      </div>
      <ModeSwitch className="mb-1.5" />
    </nav>
  );
}
