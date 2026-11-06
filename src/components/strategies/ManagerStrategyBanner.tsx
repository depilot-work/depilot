"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Address } from "viem";
import { useManagerStrategy } from "@/hooks/useManagerStrategy";
import { Notice } from "@/components/ui/Notice";

// The strategy a manager page was opened for (task_227): on every tab of /manager/<chain>/<address> while
// the link carries ?strategy=<slug>. Says what the first placement is, in the playbook's words, and
// points at Allocate, where the strategy's pool gets the strategy's range. Never a stored binding.
export function ManagerStrategyBanner({ chainId, manager }: { chainId: number; manager: Address }) {
  const s = useManagerStrategy(chainId, manager);
  const pathname = usePathname();
  if (s.state === "none" || s.state === "loading") return null;
  if (s.state === "unavailable") {
    return (
      <Notice tone="warn" title="The strategy does not apply here">
        {s.reason}{" "}
        <Link href={`/strategies/${s.slug}`} className="text-accent underline underline-offset-2">
          Open the strategy
        </Link>
      </Notice>
    );
  }
  const t = s.template;
  const base = `/manager/${chainId}/${manager}`;
  const onAllocate = pathname === `${base}/allocate`;
  const fixed = t.pools.find((p) => p.widthTicks !== null)?.widthTicks;
  return (
    <div data-testid="manager-strategy" className="rounded-[14px] border border-accent-line bg-accent-soft px-4 py-3.5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <div className="text-[10.5px] font-bold uppercase tracking-[.1em] text-accent">Strategy · Envelop Think Tank</div>
          <Link href={`/strategies/${t.slug}`} className="mt-0.5 block text-[14px] font-semibold leading-snug text-tx hover:underline">
            {t.title}
          </Link>
        </div>
        {!onAllocate && (
          <Link href={`${base}/allocate?strategy=${t.slug}`} className="btn-accent shrink-0 px-3.5 py-2 text-[12.5px]">
            Place liquidity as the playbook says
          </Link>
        )}
      </div>
      {t.entry && (
        <p className="mt-2 text-[12.5px] leading-relaxed text-tx2">
          <span className="font-semibold text-tx">At start. </span>
          {t.entry}
        </p>
      )}
      <p className="mt-1.5 text-[12px] leading-relaxed text-tx3">
        {fixed
          ? `On Allocate, the strategy's pool starts from its range: ${fixed} ticks wide, centred on the price.`
          : "This strategy sizes its range from volatility. Allocate starts from the standard range; widen or narrow it in Advanced as the step above says, or leave the sizing to an agent."}{" "}
        {t.operator.required
          ? `Afterwards it needs an operator to ${t.operator.actions.join(", ") || "act"} (Operators).`
          : "Afterwards it is left alone until the horizon ends."}
      </p>
    </div>
  );
}
