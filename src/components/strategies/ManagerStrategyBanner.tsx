"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { Address } from "viem";
import { SITE_URL } from "@config/app";
import { useManagerStrategy } from "@/hooks/useManagerStrategy";
import { useStrategyBindings } from "@/hooks/useStrategyBindings";
import { signError, useBindStrategy } from "@/hooks/useBindStrategy";
import { useWatches } from "@/hooks/useWatch";
import { useManagerRole } from "@/hooks/useManagerRole";
import { withoutStrategy } from "@/lib/strategyBinding";
import { isStrategyPool } from "@/lib/strategyTemplate";
import { poolIdOf } from "@/lib/planner/allocate";
import { usePortfolio } from "@/hooks/usePortfolio";
import { agentCommand } from "@/lib/strategyAgent";
import { Notice } from "@/components/ui/Notice";
import { CopyButton } from "@/components/CopyButton";
import { WatchPanel } from "@/components/strategies/WatchPanel";

// The strategy a manager page was opened for (task_227): on every tab of /manager/<chain>/<address> while
// the link carries ?strategy=<slug>. Says what the first placement is, in the playbook's words, and
// points at Allocate, where the strategy's pool gets the strategy's range. Never a stored binding.
//
// × leaves the strategy (task_229): the same page without ?strategy, so the tabs stop carrying it and
// Allocate seeds its usual range; since task_231 it also forgets this browser's binding of the
// manager's positions to it. Nothing on chain is undone — what was placed stays placed.
//
// task_232: the Watcher — the cloud follows the strategy's positions and tells the owner when it calls
// for an action (WatchPanel).
//
// task_234: the binding is shared — the owner signs it once ("Save to all devices") and every browser
// shows the strategy, as an active watch already does. × forgets a shared binding with one more
// signature; while the Watcher follows the strategy, it is turned off there first.
//
// task_240: positions the owner opened in the strategy's pool before (or without) the strategy can be
// taken under it with one Bind signature, so the Watcher can follow them without placing anew.
//
// task_231: "Run it with an agent" — the one command that installs the strategy for the user's own
// depilot-operator agent (1.7+) and binds it to this manager's positions in the strategy's pool.
export function ManagerStrategyBanner({ chainId, manager }: { chainId: number; manager: Address }) {
  const s = useManagerStrategy(chainId, manager);
  const pathname = usePathname();
  const params = useSearchParams();
  const router = useRouter();
  const { update } = useStrategyBindings();
  // task_248: binding, leaving and the Watcher are the owner's; placing liquidity and running an agent
  // are the owner's or an operator's. A visitor does not see the card at all (owner, 2026-11-12): it is
  // the owner's working surface, not a description of the manager.
  const role = useManagerRole(chainId, manager, s.state === "ok" || s.state === "unavailable");
  const isOwner = role.isOwner;
  const bind = useBindStrategy(chainId, manager);
  const { data: watches } = useWatches(chainId, manager);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Read only when it can be offered: the owner, the strategy applies, nothing follows it yet.
  const adoptable = s.state === "ok" && s.salts.length === 0 && isOwner;
  const { data: portfolio } = usePortfolio(adoptable ? manager : undefined, chainId);
  const existing =
    adoptable && portfolio ? portfolio.filter((p) => p.liquidity > 0n && isStrategyPool(s.template, poolIdOf(p.key))).map((p) => p.salt.toLowerCase()) : [];
  if (s.state === "none" || s.state === "loading") return null;
  if (role.loading || !role.canOperate) return null;
  const slug = s.slug;
  const shared = s.state === "ok" ? s.sharedSalts : [];
  const strategyId = `think-tank/${slug}`;
  const watched = (watches ?? []).some((w) => w.strategy.id === strategyId && w.status === "active");
  const signing = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(signError(e));
    } finally {
      setBusy(false);
    }
  };
  const leave = async () => {
    // A shared binding is the owner's to forget, with a signature; a visitor cannot take it off the page.
    if (shared.length) await bind(strategyId, []);
    update((list) => withoutStrategy(list, chainId, manager, slug));
    const rest = new URLSearchParams(params.toString());
    rest.delete("strategy");
    const q = rest.toString();
    router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false });
  };
  const closeTitle = watched ? "The Watcher follows this strategy: turn it off first" : shared.length ? "Leave the strategy on every device (one signature)" : "Leave the strategy";
  const close = !isOwner ? null : (
    <button
      onClick={() => signing(leave)}
      disabled={busy || (watched && shared.length > 0)}
      className="-mr-1 -mt-1 shrink-0 px-1 text-[20px] leading-none text-tx3 hover:text-tx disabled:opacity-40"
      aria-label="Leave the strategy"
      title={closeTitle}
    >
      ×
    </button>
  );
  if (s.state === "unavailable") {
    return (
      <div className="relative">
        <Notice tone="warn" title="The strategy does not apply here">
          {s.reason}{" "}
          <Link href={`${SITE_URL}/strategies/${s.slug}`} className="text-accent underline underline-offset-2">
            Open the strategy
          </Link>
          {error && <span className="mt-1 block text-danger">{error}</span>}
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
          <div className="text-[10.5px] font-bold uppercase tracking-[.1em] text-accent">Strategy · Depilot Think Tank</div>
          <Link href={`${SITE_URL}/strategies/${t.slug}`} className="mt-0.5 block text-[14px] font-semibold leading-snug text-tx hover:underline">
            {t.title}
          </Link>
        </div>
        <div className="flex shrink-0 items-start gap-3">
          {!onAllocate && role.canOperate && (
            <Link href={`${base}/allocate?strategy=${t.slug}`} className="btn-accent px-3.5 py-2 text-[12.5px]">
              Place liquidity as the playbook says
            </Link>
          )}
          {close}
        </div>
      </div>
      {s.salts.length === 0 ? (
        <>
          {t.entry && (
            <p className="mt-2 text-[12.5px] leading-relaxed text-tx2">
              <span className="font-semibold text-tx">At start. </span>
              {t.entry}
            </p>
          )}
          {existing.length > 0 && (
            <p data-testid="strategy-adopt" className="mt-2 text-[12.5px] leading-relaxed text-tx2">
              <span className="font-semibold text-tx">Already here. </span>
              This manager has {existing.length === 1 ? "a position" : `${existing.length} positions`} in the strategy&apos;s pool, opened
              without it. The strategy and the Watcher can follow {existing.length === 1 ? "it" : "them"} as {existing.length === 1 ? "it is" : "they are"}: nothing
              is moved on chain.{" "}
              <button
                onClick={() => signing(() => bind(strategyId, existing))}
                disabled={busy}
                className="text-accent underline underline-offset-2 disabled:opacity-50"
                title="One signature, no gas: the binding is stored by the Watcher service and shown on every device"
              >
                {busy ? "Sign in your wallet…" : existing.length === 1 ? "Follow it by the strategy" : `Follow these ${existing.length} by the strategy`}
              </button>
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
        </>
      ) : (
        <p className="mt-2 text-[12.5px] leading-relaxed text-tx2">
          <span className="font-semibold text-tx">Following it: </span>
          {s.salts.length === 1 ? "one position" : `${s.salts.length} positions`} placed by the playbook, marked “Strategy”
          in Portfolio. Other positions of this manager are not part of it.{" "}
          {shared.length === s.salts.length ? (
            <span className="text-tx3">Shown on every device.</span>
          ) : isOwner ? (
            <>
              <span className="text-tx3">{shared.length ? "Some are saved" : "Saved"} only in this browser. </span>
              <button
                onClick={() => signing(() => bind(strategyId, s.salts))}
                disabled={busy}
                className="text-accent underline underline-offset-2 disabled:opacity-50"
                title="One signature, no gas: the binding is stored by the Watcher service and shown to anyone who opens this manager"
              >
                {busy ? "Sign in your wallet…" : "Save to all devices"}
              </button>
            </>
          ) : null}
        </p>
      )}
      {error && <p className="mt-1.5 text-[11.5px] text-danger">{error}</p>}
      <WatchPanel chainId={chainId} manager={manager} strategyId={t.strategyId} salts={s.salts} isOwner={isOwner} />
      {role.canOperate && <AgentHandOff chainId={chainId} manager={manager} slug={t.slug} salts={s.salts} operator={t.operator} />}
    </div>
  );
}

function AgentHandOff({
  chainId,
  manager,
  slug,
  salts,
  operator,
}: {
  chainId: number;
  manager: Address;
  slug: string;
  salts: string[];
  operator: { required: boolean; actions: string[] };
}) {
  const cmd = agentCommand({ slug, manager, salts });
  return (
    <details data-testid="strategy-agent" className="group mt-3 border-t border-accent-line pt-2.5">
      <summary className="cursor-pointer list-none text-[12.5px] font-semibold text-accent [&::-webkit-details-marker]:hidden">
        <span className="inline-block transition group-open:rotate-90">›</span> Run it with an agent
      </summary>
      <div className="mt-2 space-y-2 text-[12px] leading-relaxed text-tx2">
        <p>
          Your own depilot-operator agent (1.7 or later) can follow this strategy for you. Run this where the agent
          lives — it installs the strategy, checked against the factory&apos;s hash, and binds it to{" "}
          {salts.length ? `the ${salts.length === 1 ? "position" : `${salts.length} positions`} you placed by it` : "this manager's positions in the strategy's pool"}
          :
        </p>
        <div className="flex items-start gap-2 rounded-[10px] border border-line2 bg-s1 px-3 py-2">
          <code className="min-w-0 flex-1 break-all font-mono text-[11.5px] text-tx">{cmd}</code>
          <CopyButton value={cmd} title="Copy the command" />
        </div>
        <p className="text-tx3">
          It starts in <b>propose</b> mode: it reports what it would do and sends nothing until you switch it to live.
          Other positions of the manager are left alone.{" "}
          {operator.required ? (
            <>
              To {operator.actions.join(", ") || "act"} it needs the agent&apos;s key set as this manager&apos;s{" "}
              <Link href={`/manager/${chainId}/${manager}/operators`} className="text-accent underline underline-offset-2">
                operator
              </Link>
              ; an operator can never withdraw.{" "}
            </>
          ) : (
            "This strategy only watches and reports, so no operator is needed. "
          )}
          <Link href={`${SITE_URL}/agents`} className="text-accent underline underline-offset-2">
            Setting up the agent
          </Link>
        </p>
      </div>
    </details>
  );
}
