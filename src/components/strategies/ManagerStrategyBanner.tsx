"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { Address } from "viem";
import { useManagerStrategy } from "@/hooks/useManagerStrategy";
import { Notice } from "@/components/ui/Notice";

// The strategy a manager page was opened for (task_227): on every tab of /manager/<chain>/<address> while
// the link carries ?strategy=<slug>. Says what the first placement is, in the playbook's words, and
// points at Allocate, where the strategy's pool gets the strategy's range. Never a stored binding.
//
// × leaves the strategy (task_229): the same page without ?strategy, so the tabs stop carrying it and
// Allocate seeds its usual range. Nothing else is undone — what was placed stays placed.
export function ManagerStrategyBanner({ chainId, manager }: { chainId: number; manager: Address }) {
  const s = useManagerStrategy(chainId, manager);
  const pathname = usePathname();
  const params = useSearchParams();
  const router = useRouter();
  if (s.state === "none" || s.state === "loading") return null;
  const leave = () => {
    const rest = new URLSearchParams(params.toString());
    rest.delete("strategy");
    const q = rest.toString();
    router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false });
  };
  const close = (
    <button
      onClick={leave}
      className="-mr-1 -mt-1 shrink-0 px-1 text-[20px] leading-none text-tx3 hover:text-tx"
      aria-label="Leave the strategy"
      title="Leave the strategy"
    >
      ×
    </button>
  );
  if (s.state === "unavailable") {
    return (
      <div className="relative">
        <Notice tone="warn" title="The strategy does not apply here">
          {s.reason}{" "}
          <Link href={`/strategies/${s.slug}`} className="text-accent underline underline-offset-2">
            Open the strategy
          </Link>
        </Notice>
        <div className="absolute right-3 top-3">{close}</div>
      </div>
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
        <div className="flex shrink-0 items-start gap-3">
          {!onAllocate && (
            <Link href={`${base}/allocate?strategy=${t.slug}`} className="btn-accent px-3.5 py-2 text-[12.5px]">
              Place liquidity as the playbook says
            </Link>
          )}
          {close}
        </div>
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
