"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { useAccount, useChainId, useSwitchChain } from "wagmi";
import { isChainDeployed } from "@/lib/contracts";
import { parseCreateProduct } from "@/lib/create/initData";
import { useManagers } from "@/hooks/useManagers";
import { ManagerCard } from "@/components/ManagerCard";
import { ManagerFilters } from "@/components/ManagerFilters";
import { useManagerFilters } from "@/hooks/useManagerFilters";
import { byChain, chainsOf, DUST_USD } from "@/lib/managerFilter";
import { Notice } from "@/components/ui/Notice";
import { CHAIN_BY_ID } from "@config/chains";
import { SITE_URL } from "@config/app";
import { friendlyError } from "@/lib/errors";
import { useStrategyTemplate } from "@/hooks/useStrategyTemplate";
import { useStrategyManagers } from "@/hooks/useStrategyManagers";
import { StrategyManagerChooser } from "@/components/strategies/StrategyManagerChooser";
import { parseStrategyParam } from "@/lib/strategyTemplate";
import { ChainIcon } from "@/components/ChainIcon";
import { chainName } from "@/lib/strategyView";
import type { SupportedChainId } from "@config/chains";

// Heavy, rarely-opened wizard (pool discovery + liquidity multicalls + manual entry): code-split so
// its bundle stays out of the /app initial load and only fetches when the user clicks Create.
const CreateManagerModal = dynamic(
  () => import("@/components/CreateManagerModal").then((m) => m.CreateManagerModal),
  { ssr: false },
);

// Wallet-gated app surface (client island). Lives under the server-rendered landing hero; holds all
// the wallet/manager logic that used to be the home page so the marketing content can be server HTML.
export function ManagersHub() {
  const { isConnected } = useAccount();
  const chainId = useChainId();
  const deployed = isChainDeployed(chainId);
  const { data, isLoading, error } = useManagers();
  const managers = data?.managers;
  // Chain is filtered here, value in the card: the row carries a chainId, the USD total is only
  // known once each card has read its manager (see src/lib/managerFilter.ts).
  const { filters, setChain, setHideDust } = useManagerFilters();
  const visible = byChain(managers ?? [], filters.chainId);
  const [createOpen, setCreateOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  const canCreate = isConnected && deployed;

  // /app?create=stable|volatile — the landing's product CTAs. It is an intent, not a command: creating
  // needs a wallet on a supported chain, so the wizard opens the moment that becomes true, which for a
  // cold visitor off the landing is the moment they finish connecting.
  //
  // It LATCHES into the same state the button sets rather than staying derived, so that a wallet that
  // locks or switches to an unsupported chain mid-transaction cannot unmount the wizard and take the
  // pending hash, the selection and the success screen with it. Adjusting state during render is the
  // documented React pattern; this converges after one pass.
  const params = useSearchParams();
  const slug = parseStrategyParam(params.get("strategy"));

  // /app?strategy=<slug> (task_225): a Think Tank strategy's manager. The template comes from the
  // server, checked; the wizard opens once it has loaded AND the wallet is on the strategy's network —
  // opening it elsewhere would only show the plain wizard.
  const tplQuery = useStrategyTemplate(slug);
  const template = tplQuery.data?.ok ? tplQuery.data.template : undefined;
  const onStrategyChain = !!template && template.chainId === chainId;
  const { switchChain, isPending: switching } = useSwitchChain();

  // task_229: the managers the wallet already owns that the strategy can run on. While any exist the
  // wizard waits for a choice — "use this one" leaves for its Allocate, "create new" opens the wizard.
  // A failed manager list counts as "none": creating stays possible.
  const owned = useStrategyManagers(isConnected ? template : undefined, error ? [] : managers);
  const [choice, setChoice] = useState<"new" | "closed" | undefined>(undefined);
  const matches = owned.matches;
  const chooserOpen = !!template && isConnected && owned.status === "ready" && matches.length > 0 && choice === undefined;
  const chooseNew = () => {
    setChoice("new");
    if (template && !onStrategyChain) switchChain({ chainId: template.chainId as SupportedChainId });
  };

  const wanted = template ? template.product : parseCreateProduct(params.get("create"));
  const ready = slug ? onStrategyChain && owned.status === "ready" && (matches.length === 0 || choice === "new") : wanted !== undefined;
  if (!createOpen && !dismissed && ready && canCreate) setCreateOpen(true);
  // Not while a strategy's template is still loading (task_238): the wizard would open as the plain one
  // and only pick the strategy up later.
  const canCreateNow = canCreate && !(slug && tplQuery.isLoading);
  const close = () => {
    setCreateOpen(false);
    setDismissed(true);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="font-display text-[22px] font-semibold leading-none">Your managers</h2>
        <button className="btn-accent" disabled={!canCreateNow} onClick={() => setCreateOpen(true)}>
          Create manager
        </button>
      </div>

      {chooserOpen && template && (
        <StrategyManagerChooser
          template={template}
          matches={matches}
          onStrategyChain={onStrategyChain}
          switching={switching}
          onCreate={chooseNew}
          onClose={() => setChoice("closed")}
        />
      )}

      {createOpen && (
        <CreateManagerModal open chainId={chainId} initialProduct={wanted} strategy={template} onClose={close} />
      )}

      {slug && tplQuery.isLoading && <p className="text-[13px] text-tx3">Loading the strategy…</p>}
      {slug && tplQuery.data && !tplQuery.data.ok && (
        <Notice tone="warn" title="This strategy can't be started here">
          {tplQuery.data.reason}{" "}
          <Link href={`${SITE_URL}/strategies/${slug}`} className="text-accent underline underline-offset-2">
            Back to the strategy
          </Link>
        </Notice>
      )}
      {template && (
        <Notice title={`Strategy: ${template.title}`}>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
            <span>
              {template.pair} · {chainName(template.chainId)} · {template.product === "stable" ? "Stable" : "Volatile"} manager.{" "}
              {!isConnected
                ? "Connect a wallet to create it."
                : owned.status === "loading"
                  ? "Checking your managers…"
                  : matches.length > 0 && choice !== "new"
                    ? `${matches.length === 1 ? "One of your managers holds" : `${matches.length} of your managers hold`} its pool.`
                    : !onStrategyChain
                      ? `It runs on ${chainName(template.chainId)}; switch your wallet there to create it.`
                      : dismissed
                        ? "Use Create manager to start again."
                        : null}
            </span>
            {isConnected && owned.status === "ready" && matches.length > 0 && choice !== "new" && (
              <button className="btn-soft px-2.5 py-1 text-[11.5px]" onClick={() => setChoice(undefined)}>
                Choose a manager or create new
              </button>
            )}
            {isConnected && !onStrategyChain && (matches.length === 0 || choice === "new") && (
              <button
                className="btn-soft inline-flex items-center gap-1.5 px-2.5 py-1 text-[11.5px]"
                disabled={switching}
                onClick={() => switchChain({ chainId: template.chainId as SupportedChainId })}
              >
                <ChainIcon id={template.chainId} size={13} />
                {switching ? "Switching…" : `Switch to ${chainName(template.chainId)}`}
              </button>
            )}
          </div>
        </Notice>
      )}

      {/* Someone who arrived from a landing CTA asked for a specific thing — say it back, so the
          connect step reads as part of that flow rather than a wall. */}
      {!isConnected && !template && (
        <Notice title="Connect a wallet">
          {wanted
            ? `Connect a wallet to create your ${wanted === "volatile" ? "Volatile" : "Stable"} manager.`
            : "Connect a wallet to view and create managers."}
        </Notice>
      )}

      {/* The wallet's chain gates *creating*, not listing: the oracle answers for every chain, so
          someone connected to an unsupported network still sees what they own. */}
      {isConnected && !deployed && (
        <Notice tone="warn" title="Depilot isn't on this network">
          Switch to a supported chain (Ethereum, Unichain, Arbitrum or Base) to create a manager. Any
          managers you already own are listed below.
        </Notice>
      )}

      {isConnected && (
        <>
          {error && (
            <Notice tone="danger" title="Couldn't load managers">
              {friendlyError(error)}
            </Notice>
          )}

          {/* The log-scan fallback only ever covers the connected chain, so say so rather than let an
              incomplete list read as the whole picture. */}
          {data?.source === "logs" && (
            <Notice tone="warn">
              Showing managers on {CHAIN_BY_ID[chainId]?.name ?? "this network"} only — the manager
              index is unavailable, so other chains could not be checked.
            </Notice>
          )}

          {managers && managers.length > 0 && (
            <ManagerFilters chains={chainsOf(managers)} filters={filters} onChain={setChain} onHideDust={setHideDust} />
          )}

          <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-4">
            {visible.map((m) => (
              <ManagerCard
                key={`${m.chainId}:${m.manager}`}
                manager={m.manager}
                chainId={m.chainId}
                hideBelowUsd={filters.hideDust ? DUST_USD : undefined}
              />
            ))}
            <button
              onClick={() => setCreateOpen(true)}
              disabled={!canCreateNow}
              className="flex min-h-[160px] flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-line2 text-tx3 transition hover:border-accent-line hover:text-accent disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-line2 disabled:hover:text-tx3"
            >
              <span className="text-3xl leading-none">+</span>
              <span className="text-[12.5px] font-semibold">New manager</span>
            </button>
          </div>

          {/* Deliberately neutral: which source is answering is only known once it has, and the
              oracle path now serves most chains in a single request. "Scanning factory logs" was
              accurate when that was the only path; naming it while the oracle may be answering
              would be a guess. */}
          {isLoading && <p className="text-[13px] text-tx3">Loading managers…</p>}
        </>
      )}
    </div>
  );
}
