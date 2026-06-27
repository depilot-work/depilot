"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMode } from "@/mode/ModeProvider";

// Manager sub-page tabs (underline-active) + the Retail/Advanced toggle.
export function ManagerNav({ base }: { base: string }) {
  const pathname = usePathname();
  const { mode, toggle } = useMode();
  const advanced = mode === "advanced";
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
              href={t.href}
              className={`-mb-px border-b-2 px-3.5 py-2.5 text-[13.5px] font-semibold transition ${
                active ? "border-accent text-tx" : "border-transparent text-tx2 hover:text-tx"
              }`}
            >
              {t.label}
            </Link>
          );
        })}
      </div>
      <button
        onClick={toggle}
        title="Toggle advanced view (full addresses + technical fields)"
        className={`mb-1.5 rounded-[9px] border px-3 py-1.5 text-[12px] font-semibold transition ${
          advanced ? "border-accent-line bg-accent-soft text-accent" : "border-line2 bg-s2 text-tx2 hover:text-tx"
        }`}
      >
        Advanced
      </button>
    </nav>
  );
}
