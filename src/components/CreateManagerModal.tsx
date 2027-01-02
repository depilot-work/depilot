"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useAccount } from "wagmi";
import { isAddress, type Address } from "viem";
import { usePoolDiscovery } from "@/hooks/usePoolDiscovery";
import { usePoolsLiquidity } from "@/hooks/usePoolsLiquidity";
import { useTokenList } from "@/hooks/useTokenList";
import { useCreateManager } from "@/hooks/useCreateManager";
import { useMode } from "@/mode/ModeProvider";
import { isVolatileCapable } from "@/lib/contracts";
import { poolsEncodable } from "@/lib/create/initData";
import {
  addSelected,
  mixesNativeAndWrapped,
  patchRange,
  poolIssue,
  removeSelected,
  toPoolConfig,
  toPoolKey,
  selectionKey,
  toggleSelected,
  type SelectedPool,
} from "@/lib/create/selection";
import { recenterAutoRanges, MAX_POOLS } from "@/lib/data/pools";
import { ManualPoolEntry } from "@/components/manager/ManualPoolEntry";
import { NoPoolsFound } from "@/components/manager/NoPoolsFound";
import { SelectedPools } from "@/components/create/SelectedPools";
import { poolIdOf } from "@/lib/planner/allocate";
import { track } from "@/lib/analytics";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { Modal } from "@/components/ui/Modal";
import { TokenGlyphStack } from "@/components/ui/TokenGlyph";
import { CheckIcon } from "@/components/ui/Icon";
import { Notice } from "@/components/ui/Notice";
import { InfoHint } from "@/components/ui/InfoHint";
import { CopyButton } from "@/components/CopyButton";
import { chainShort } from "@config/chainMeta";
import { WETH_BY_CHAIN } from "@config/tokens";
import { CHAIN_BY_ID } from "@config/chains";
import { friendlyError } from "@/lib/errors";
import { TxFeedback } from "@/components/ui/TxFeedback";
import { fmtAprWindow, fmtDateTime, fmtFeePct, fmtUsd, shortAddr, staleAprHint } from "@/lib/format";
import { nameByteLength, MAX_NAME_BYTES } from "@/lib/name";
import type { Product } from "@/lib/product";
import { isTemplatePool, strategyPoolChoices, templateCandidates, templateName, type StrategyTemplate } from "@/lib/strategyTemplate";
import type { PoolCandidate } from "@/lib/data/pools";
import { chainName } from "@/lib/strategyView";
// Presets are parked: the cards stay visible as a roadmap but select nothing. They used to be a
// blind "top-N of whatever discovery returned", which on a thin or momentarily empty chain read as
// three identical (or three empty) rows with no way to tell curation from a failed fetch.
const PRESETS = [
  { key: "conservative", label: "Conservative", blurb: "One deep, low-fee pool" },
  { key: "balanced", label: "Balanced", blurb: "A pair of complementary pools" },
  { key: "aggressive", label: "Aggressive", blurb: "Several pools, higher fee tiers" },
] as const;
type Tab = "presets" | "select" | "manual";

/** A strategy's pools as the wizard's selection (task_225) — through addSelected, so the cap holds. */
function seedPools(t: StrategyTemplate | undefined): SelectedPool[] {
  return t ? templateCandidates(t).reduce<SelectedPool[]>((l, c) => addSelected(l, c), []) : [];
}

export function CreateManagerModal({
  open,
  chainId,
  initialProduct,
  strategy,
  onClose,
}: {
  open: boolean;
  chainId: number;
  /** From /app?create=… — an explicit request, so step 1 can say when the chain can't honour it. */
  initialProduct?: Product;
  /**
   * From /app?strategy=<slug> (task_225): a Think Tank strategy's checked template. On its own network
   * it fixes the product and the pools; "Start from scratch" drops it for the ordinary wizard.
   */
  strategy?: StrategyTemplate;
  onClose: () => void;
}) {
  const router = useRouter();
  const { address } = useAccount();
  const { mode } = useMode();
  const advanced = mode === "advanced";
  const volCapable = isVolatileCapable(chainId);

  // The strategy applies only on its own network and until the user opts out. Derived, not stored: a
  // wallet that switches chains with the wizard open falls back to the plain wizard by itself.
  const [fromScratch, setFromScratch] = useState(false);
  const tpl = strategy && strategy.chainId === chainId && !fromScratch ? strategy : undefined;

  // Product fork (Step 1): Stable (stable pairs, one fixed range per pool) vs Volatile (any V4 pair,
  // per-allocation ranges, many positions per pool). Volatile is gated on the chain having a volatileImpl.
  //
  // ManagersHub renders `{createOpen && <CreateManagerModal open …/>}`, so closing UNMOUNTS this
  // component and every open starts from these initialisers — which is why there is no reset effect
  // (there was one, and it could only ever run on mount). Anyone hoisting this to a permanently
  // mounted modal with an `open` toggle has to bring the reset back, or state leaks between opens.
  const [product, setProduct] = useState<Product>(() =>
    tpl ? tpl.product : initialProduct === "volatile" && volCapable ? "volatile" : "stable",
  );
  const isStable = product === "stable";

  // Stable → discovered stable pools; Volatile → top-TVL V4 pools (the Uniswap Explore source).
  const discovery = usePoolDiscovery(chainId, isStable);
  // No discovery source at all on this chain (testnets — the mainnets are covered by the explore
  // gateway even where no subgraph is served): Select-pools is "coming soon" and only Manual works.
  const comingSoon = !discovery.hasSource;
  const candidates = useMemo(() => discovery.data ?? [], [discovery.data]);
  const { tokens } = useTokenList(chainId); // Manual tab symbol search

  const [step, setStep] = useState(1);
  const [name, setName] = useState(() => (tpl ? templateName(tpl) : ""));
  const [ownerOverride, setOwnerOverride] = useState("");
  const [tab, setTab] = useState<Tab>(() => (comingSoon ? "manual" : "select"));

  // ONE selection, shared by every tab. It used to be a Set of discovery keys plus a separate array of
  // manual pools, and `selected` read only the one belonging to the open tab — so picking three pools
  // and then adding a fourth by hand deployed a one-pool manager. Every mutation goes through the pure
  // helpers in lib/create/selection, which hold the dedupe and the MAX_POOLS cap.
  const [selected, setSelected] = useState<SelectedPool[]>(() => seedPools(tpl));

  // The wallet can switch chains with the wizard open, and a pool selection is chain-scoped: those
  // token addresses mean something else, or nothing, on the next chain. Encoding them would deploy a
  // manager whose pools do not exist there. It used to clear itself by accident — the selection was
  // derived from the discovery result, which refetched — and now it has to be said out loud. Adjusting
  // during render is React's documented pattern for "reset when a prop changes" (see IntegerInput).
  const [lastChain, setLastChain] = useState(chainId);
  if (chainId !== lastChain) {
    setLastChain(chainId);
    setSelected(seedPools(tpl));
    setStep(1);
    setTab(comingSoon ? "manual" : "select");
    // Re-read the deep link on the new chain: someone told to "switch network to create a Volatile
    // manager" must land on Volatile, not on the Stable we downgraded them to.
    setProduct(tpl ? tpl.product : initialProduct === "volatile" && volCapable ? "volatile" : "stable");
  }
  // The strategy can arrive after the wizard opened (task_238: its template still loading), and it
  // goes away on "Start from scratch". The initialisers above saw only the first `tpl`, so re-seed
  // product, name and pools whenever it changes — otherwise the banner and locked pools render while
  // the deploy carries the mount-time product and none of the strategy's pools. Going to undefined
  // does what startFromScratch does (nothing selected, no name, product kept).
  const [lastTplSlug, setLastTplSlug] = useState(tpl?.slug);
  if (tpl?.slug !== lastTplSlug) {
    setLastTplSlug(tpl?.slug);
    setSelected(seedPools(tpl));
    setName(tpl ? templateName(tpl) : "");
    if (tpl) setProduct(tpl.product);
  }
  // Volatile on a chain with no volatileImpl leaves `impl` undefined, which silently disables
  // prediction and makes Deploy a no-op. Clear the selection with it — a pool picked for one product
  // has no business seeding the other (the same reason pickProduct clears).
  if (product === "volatile" && !volCapable) {
    setProduct("stable");
    setSelected([]);
  }

  // On a strategy (task_226): its pools stay selected and cannot be dropped; other pools of the same
  // pair may be added next to them. Keys of the template's pools, for SelectedPools' lock.
  const choices = useMemo(() => (tpl ? strategyPoolChoices(tpl, candidates) : undefined), [tpl, candidates]);
  const lockedKeys = useMemo(() => new Set(tpl ? templateCandidates(tpl).map(selectionKey) : []), [tpl]);

  const count = selected.length;
  const atCap = count >= MAX_POOLS;
  const selectedKeys = useMemo(() => new Set(selected.map(selectionKey)), [selected]);

  // Advanced only, as on the old create pages: the NFT goes to this address instead of the connected
  // wallet. It feeds the factory's nonce → predictManagerAddress, so it moves the predicted address.
  const overrideValid = ownerOverride === "" || isAddress(ownerOverride);
  const owner = advanced && isAddress(ownerOverride) ? (ownerOverride as Address) : address;

  // Live tick per selected pool → range centered on the price (handles cross-decimal / depeg). Volatile
  // has no range at creation, so it reads no ticks at all — one multicall less per selection change.
  const poolIds = useMemo(() => (isStable ? selected.map((s) => poolIdOf(toPoolKey(s))) : []), [isStable, selected]);
  const { ticks, isLoading: ticksLoading } = usePoolsLiquidity(poolIds, chainId);

  // Re-center every still-automatic range once its live tick lands. `ticks` is a fresh object on every
  // render (usePoolsLiquidity builds it inline), so this effect re-runs constantly and terminates only
  // because recenterAutoRanges returns the SAME array when nothing moved. Keep that contract.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- re-centering auto ranges on the live tick is the effect's purpose
    setSelected((prev) => recenterAutoRanges(prev, ticks));
  }, [ticks]);

  // Name is optional (blank ⇒ contract default) but, if given, must fit bytes32.
  const nameTooLong = nameByteLength(name) > MAX_NAME_BYTES;

  const pools = useMemo(() => selected.map(toPoolConfig), [selected]);
  // Volatile reads the same PoolConfig[]; buildInitData drops the ranges for it. A pool whose numbers
  // cannot be encoded — an unresolved tickSpacing from discovery, and therefore a degenerate range —
  // is reported here so step 3 can explain itself; the encoder refuses it either way.
  const encodable = poolsEncodable(product, pools);
  const firstIssue = selected.map((s) => poolIssue(s, product)).find(Boolean);
  // task_338: a Volatile manager with both native-ETH and WETH pools strands one unit on every move.
  const mixesEthWeth = !isStable && mixesNativeAndWrapped(selected, WETH_BY_CHAIN[chainId]);

  const { predictedAddress, create, hash, isPending, isConfirming, isConfirmed, createdAddress, error, reverted, receiptError, oracle } =
    useCreateManager({ product, owner, chainId, name, pools });

  const explorer = CHAIN_BY_ID[chainId]?.blockExplorers?.default?.url;

  useOnConfirmed(isConfirmed && !!createdAddress, () => {
    track("create_manager", { chain_id: chainId, pool_count: count, manager: createdAddress, ...(tpl ? { strategy: tpl.slug } : {}) });
    setStep(4);
  });

  // Switching product clears the selection: a pool discovered under the volatile source is a valid
  // pool either way, but carrying an ETH/USDC pick into a Stable manager is a foot-gun.
  function pickProduct(next: Product) {
    setProduct(next);
    setSelected([]);
  }

  // Out of the strategy: the ordinary wizard, nothing of the strategy's left selected or named.
  function startFromScratch() {
    setFromScratch(true);
    setSelected([]);
    setName("");
  }

  function deploy() {
    if (!owner || count === 0 || nameTooLong || !encodable) return;
    create();
  }

  return (
    <Modal open={open} onClose={onClose}>
      {/* role/aria as in StartWizard; data-testid anchors the wallet e2e (task_293). */}
      <div role="dialog" aria-modal="true" aria-labelledby="create-manager-title" data-testid="create-manager-dialog">
      {/* header — sticky: the Modal panel scrolls inside itself, and Close must stay in reach */}
      <div className="sticky top-0 z-10 flex items-center justify-between rounded-t-[22px] border-b border-line bg-s1 px-6 py-4">
        <h2 id="create-manager-title" className="font-display text-[17px] font-semibold">Create manager</h2>
        <button onClick={onClose} className="text-[20px] text-tx3 hover:text-tx" aria-label="Close">×</button>
      </div>

      {step < 4 && (
        <div className="flex items-center gap-2.5 px-6 pt-4">
          {[
            { n: 1, label: "Setup" },
            { n: 2, label: "Pools" },
            { n: 3, label: "Review" },
          ].map((st, i) => (
            <Fragment key={st.n}>
              <div className="flex items-center gap-2">
                <span
                  className={`flex h-6 w-6 items-center justify-center rounded-full text-[12px] font-bold ${
                    step >= st.n ? "bg-accent text-[#03110C]" : "border border-line2 bg-s2 text-tx3"
                  }`}
                >
                  {st.n}
                </span>
                <span className={`text-[12.5px] font-semibold ${step >= st.n ? "text-tx" : "text-tx3"}`}>{st.label}</span>
              </div>
              {i < 2 && <span className={`h-px flex-1 ${step > st.n ? "bg-accent" : "bg-line2"}`} />}
            </Fragment>
          ))}
        </div>
      )}

      <div className="space-y-4 p-6">
        {step === 1 && (
          <>
            {tpl && <StrategyBanner t={tpl} onScratch={startFromScratch} />}
            <Field label="Manager type">
              <div className="flex rounded-[11px] border border-line2 bg-bg p-1 text-[12.5px] font-semibold">
                {(["stable", "volatile"] as const).map((pr) => {
                  // A strategy fixes the product: its template was checked for exactly this one.
                  const disabled = (pr === "volatile" && !volCapable) || (!!tpl && pr !== tpl.product);
                  return (
                    <button
                      key={pr}
                      disabled={disabled}
                      onClick={() => !disabled && pickProduct(pr)}
                      className={`flex-1 rounded-[8px] px-3 py-1.5 leading-tight transition ${
                        product === pr ? "bg-s3 text-tx" : "text-tx3 hover:text-tx"
                      } ${disabled ? "cursor-not-allowed opacity-60 hover:text-tx3" : ""}`}
                    >
                      {pr === "stable" ? "Stable" : "Volatile"}
                      {disabled && (
                        <span className="block text-[9px] font-medium text-tx3">
                          {tpl && pr !== tpl.product ? "Not this strategy" : "Not on this chain"}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="text-[11.5px] text-tx3">
                {isStable
                  ? "Pegged pairs (USDC/USDT…). One fixed range per pool, set now — lower-touch, steady fees."
                  : "Any V4 pair (ETH/USDC…). You pick the price range per allocation and can hold several ranges per pool — more control, more active."}
              </div>
              {/* Asked for Volatile from the landing, landed on a chain that has no volatileImpl. Say
                  so — silently starting a Stable manager is how someone creates the wrong product. */}
              {initialProduct === "volatile" && !volCapable && (
                <Notice tone="warn">
                  Volatile managers aren&apos;t on {CHAIN_BY_ID[chainId]?.name ?? "this network"} yet — this
                  will be a Stable one. Switch network to create a Volatile manager.
                </Notice>
              )}
            </Field>
            <Field label="Manager name">
              <input
                className={`w-full rounded-[11px] border bg-bg px-3 py-2.5 text-[14px] outline-none placeholder:text-tx3 ${
                  nameTooLong ? "border-danger" : "border-line2"
                }`}
                data-testid="manager-name-input"
                placeholder={isStable ? "My stable vault" : "My volatile vault"}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <div className={`text-[11.5px] ${nameTooLong ? "text-danger" : "text-tx3"}`}>
                {nameTooLong
                  ? `Too long — max ${MAX_NAME_BYTES} bytes (${nameByteLength(name)}).`
                  : "Optional · stored on-chain · leave blank for the default name."}
              </div>
            </Field>
            {advanced && (
              <Field label="Owner (advanced)">
                <input
                  className={`num w-full rounded-[11px] border bg-bg px-3 py-2.5 text-[13px] outline-none placeholder:text-tx3 ${
                    overrideValid ? "border-line2" : "border-danger"
                  }`}
                  data-testid="owner-input"
                  placeholder={address ?? "0x…"}
                  value={ownerOverride}
                  onChange={(e) => setOwnerOverride(e.target.value)}
                />
                <div className={`text-[11.5px] ${overrideValid ? "text-tx3" : "text-danger"}`}>
                  {overrideValid
                    ? "Defaults to the connected wallet. Receives the singleton NFT — and with it the funds."
                    : "Not a valid address — the NFT will go to the connected wallet."}
                </div>
              </Field>
            )}
            <Field label="Network">
              <div className="flex items-center justify-between rounded-[11px] border border-line bg-s2 px-3 py-2.5 text-[13.5px]">
                <span>{CHAIN_BY_ID[chainId]?.name ?? chainShort(chainId)}</span>
                <span className="text-[11.5px] text-tx3">From your wallet</span>
              </div>
            </Field>
            <div className="flex justify-end pt-1">
              <button className="btn-accent" disabled={nameTooLong} onClick={() => setStep(2)}>Continue</button>
            </div>
          </>
        )}

        {step === 2 && tpl && (
          <>
            <StrategyBanner t={tpl} onScratch={startFromScratch} />
            <div className="text-[12px] leading-relaxed text-tx2">
              The strategy&apos;s {tpl.pools.length === 1 ? "pool is" : "pools are"} selected and stay{tpl.pools.length === 1 ? "s" : ""}.
              You can add other {tpl.pair} pools of this network next to {tpl.pools.length === 1 ? "it" : "them"} — the
              playbook covers only the strategy&apos;s own.
            </div>
            <div className="mb-1.5 text-[11px] text-tx3">{tpl.pair} pools · Fee · APR · TVL</div>
            <div data-testid="available-pools" className="max-h-[min(260px,34dvh)] space-y-1.5 overflow-y-auto">
              {choices?.own.map((c) => (
                <CandidateRow key={selectionKey(c)} c={c} chainId={chainId} on locked onToggle={() => {}} />
              ))}
              {choices?.extra.map((c) => {
                const k = selectionKey(c);
                const on = selectedKeys.has(k);
                return (
                  <CandidateRow
                    key={k}
                    c={c}
                    chainId={chainId}
                    on={on}
                    blocked={atCap && !on}
                    onToggle={() => setSelected((l) => (isTemplatePool(tpl, c) ? l : toggleSelected(l, c)))}
                  />
                );
              })}
              {discovery.isLoading ? (
                <Notice>Looking for other {tpl.pair} pools…</Notice>
              ) : (
                choices?.extra.length === 0 && (
                  <div className="px-1 text-[11.5px] text-tx3">
                    {discovery.hasSource && !discovery.isError
                      ? `No other ${tpl.pair} pools found on ${CHAIN_BY_ID[chainId]?.name ?? "this network"}.`
                      : "Other pools could not be listed right now."}
                  </div>
                )
              )}
            </div>
            <SelectedPools
              pools={selected}
              chainId={chainId}
              product={product}
              editable={false}
              onPatch={(k, field, v) => setSelected((l) => patchRange(l, k, field, v))}
              onRemove={(k) => setSelected((l) => (lockedKeys.has(k) ? l : removeSelected(l, k)))}
              isLocked={(k) => lockedKeys.has(k)}
            />
            {product === "volatile" && (
              <div className="text-[11.5px] text-tx3">
                No range is set now: a Volatile manager picks it on every placement, as the strategy&apos;s playbook says.
              </div>
            )}
            <div className="flex justify-between pt-1">
              <button className="btn-secondary" onClick={() => setStep(1)}>Back</button>
              <button className="btn-accent" disabled={count === 0} onClick={() => setStep(3)}>Review ({count} selected)</button>
            </div>
          </>
        )}

        {step === 2 && !tpl && (
          <>
            <div className="flex rounded-[11px] border border-line2 bg-bg p-1 text-[12.5px] font-semibold">
              {(["presets", "select", "manual"] as Tab[]).map((md) => {
                const soon = comingSoon && md !== "manual"; // discovery-backed modes; Manual always works
                return (
                  <button
                    key={md}
                    disabled={soon}
                    onClick={() => !soon && setTab(md)}
                    className={`flex-1 rounded-[8px] px-3 py-1.5 leading-tight transition ${
                      tab === md ? "bg-s3 text-tx" : "text-tx3 hover:text-tx"
                    } ${soon ? "cursor-not-allowed opacity-60 hover:text-tx3" : ""}`}
                  >
                    {md === "presets" ? "Presets" : md === "select" ? "Select pools" : "Manual"}
                    {soon && <span className="block text-[9px] font-medium text-tx3">Coming soon</span>}
                  </button>
                );
              })}
            </div>

            {tab === "manual" ? (
              // key={product}: the fee/spacing defaults are seeded into its own state, so the form has
              // to remount when the product changes or it keeps offering 100/1 for an ETH pair.
              <ManualPoolEntry
                key={product}
                pools={selected}
                onAdd={(c) => setSelected((l) => addSelected(l, c))}
                tokens={tokens}
                chainId={chainId}
                discovered={candidates}
                feeDefault={isStable ? 100 : 3000}
                spacingDefault={isStable ? 1 : 60}
              />
            ) : !discovery.hasSource ? (
              <Notice tone="warn">
                Pool discovery is coming soon on {CHAIN_BY_ID[chainId]?.name ?? "this network"}. Use the
                Manual tab to add a pool by its tokens &amp; fee.
              </Notice>
            ) : tab === "presets" ? (
              <div className="space-y-2">
                <Notice>
                  Curated presets are coming soon. Pick your pools on <b>Select pools</b>, or add one by
                  its tokens &amp; fee on <b>Manual</b>.
                </Notice>
                {PRESETS.map((p) => (
                  <div
                    key={p.key}
                    aria-disabled
                    className="flex w-full cursor-not-allowed items-center justify-between rounded-[12px] border border-line bg-bg px-4 py-3 text-left opacity-60"
                  >
                    <div>
                      <div className="text-[14px] font-semibold">{p.label}</div>
                      <div className="text-[11.5px] text-tx3">{p.blurb}</div>
                    </div>
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-tx3">Coming soon</span>
                  </div>
                ))}
              </div>
            ) : (
              <>
                {/* Above the scroll container on purpose: InfoHint's popup opens upward and would be
                    clipped by `overflow-y-auto`. It also cannot live inside a pool row — the row is
                    itself a <button>, and a nested button is invalid and swallows the row's click. */}
                <div className="mb-1.5 flex items-center gap-1 text-[11px] text-tx3">
                  <span>Fee · APR · TVL</span>
                  <InfoHint
                    label="APR"
                    text="APR is an estimate, not a promise: trailing fees divided by pool TVL, annualized over the last 24 hours — the same window on every network, so two pools here are always comparable. A single day is responsive but jumpy: one large swap can move it several-fold, and a pool younger than a day has nothing behind the figure at all. On networks served by Uniswap's data API the figure is Uniswap's own: the fee actually charged, net of the protocol's share."
                  />
                </div>
                {/* Keeps its own height whatever the Selected list below holds; capped by the viewport
                    too, so that on a phone Selected and the Review button still fit beside it. */}
                <div data-testid="available-pools" className="max-h-[min(260px,34dvh)] space-y-1.5 overflow-y-auto">
                {discovery.aprStale && !discovery.isLoading ? (
                  // A frozen gateway snapshot (task_218): the list and TVL stand, the APR is withheld.
                  <Notice tone="warn">
                    Uniswap&apos;s pool data has not updated
                    {discovery.dataAt !== undefined ? ` since ${fmtDateTime(discovery.dataAt / 1000)}` : ""}, so APR is
                    hidden until it does. TVL is from that snapshot.
                  </Notice>
                ) : discovery.stale && !discovery.isLoading && (
                  <Notice tone="warn">
                    Showing the last list we could fetch — Uniswap&apos;s pool data source is
                    temporarily unavailable, so a pool may be missing.
                  </Notice>
                )}
                {discovery.isLoading ? (
                  <Notice>Discovering pools…</Notice>
                ) : discovery.isError ? (
                  <Notice tone="danger">{friendlyError(discovery.error)}</Notice>
                ) : candidates.length === 0 ? (
                  <NoPoolsFound chainId={chainId} tried={discovery.tried} stableOnly={isStable} />
                ) : (
                  candidates.map((c) => {
                    const k = selectionKey(c);
                    const on = selectedKeys.has(k);
                    // At the cap, only the already-selected rows stay live — so a full manager can
                    // still be rearranged, but nothing past MAX_POOLS can be picked (the contract reverts).
                    const blocked = atCap && !on;
                    return (
                      <CandidateRow key={k} c={c} chainId={chainId} on={on} blocked={blocked} onToggle={() => setSelected((l) => toggleSelected(l, c))} />
                    );
                  })
                )}
                </div>
              </>
            )}

            {/* One list under every tab: what the manager will actually be created with. */}
            <SelectedPools
              pools={selected}
              chainId={chainId}
              product={product}
              editable={advanced}
              onPatch={(k, field, v) => setSelected((l) => patchRange(l, k, field, v))}
              onRemove={(k) => setSelected((l) => removeSelected(l, k))}
            />
            {mixesEthWeth && (
              <Notice tone="warn">
                These pools mix native ETH and WETH. On Uniswap v4 they are different tokens: money in a WETH
                pool reaches an ETH pool only through a swap, which pays a pool fee, and an operator cannot wrap
                or unwrap. Pick pools of one kind unless you need both.
              </Notice>
            )}

            <TxFeedback status={{ error, reverted, receiptError, hash }} what="creating the manager" chainId={chainId} />
            <div className="flex justify-between pt-1">
              <button className="btn-secondary" onClick={() => setStep(1)}>Back</button>
              <button className="btn-accent" disabled={count === 0} onClick={() => setStep(3)}>Review ({count} selected)</button>
            </div>
          </>
        )}

        {step === 3 && (
          <>
            <div className="space-y-2.5 rounded-[12px] border border-line bg-bg p-4 text-[13.5px]">
              {tpl && <Row k="Strategy" v={tpl.title} truncate />}
              <Row k="Name" v={name || "—"} />
              <Row k="Type" v={isStable ? "Stable" : "Volatile"} />
              <Row k="Network" v={CHAIN_BY_ID[chainId]?.name ?? chainShort(chainId)} />
              <Row k="Pools" v={String(count)} />
              {/* Only when it is NOT you: an override is easy to leave in the field by accident, and
                  the NFT is the manager — whoever holds it holds the funds. */}
              {owner && address && owner.toLowerCase() !== address.toLowerCase() && (
                <Row k="Owner" v={shortAddr(owner)} mono />
              )}
              <Row k="Deploy cost" v="~ gas only" />
              {/* The address is known before the transaction (CREATE2 on keccak256(initData)), which
                  is how you can fund a manager that does not exist yet. It moves with any change to
                  the name or the selection, so it lives here rather than on step 1. */}
              <div className="flex items-center justify-between gap-2">
                <span className="text-tx3">Predicted address</span>
                <span className="flex items-center gap-1.5">
                  <span className="num font-semibold text-tx">
                    {predictedAddress ? (advanced ? predictedAddress : shortAddr(predictedAddress)) : "…"}
                  </span>
                  {predictedAddress && <CopyButton value={predictedAddress} title="Copy predicted address" />}
                </span>
              </div>
              {hash && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-tx3">Transaction</span>
                  {explorer ? (
                    <a
                      className="num text-accent underline underline-offset-2"
                      href={`${explorer}/tx/${hash}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {shortAddr(hash)}
                    </a>
                  ) : (
                    <span className="num text-tx">{shortAddr(hash)}</span>
                  )}
                </div>
              )}
            </div>
            {/* Name the actual reason. "Missing tick spacing" was the only reason while ranges were
                derived automatically; Advanced can hand-edit a tick now, and telling someone to swap a
                perfectly good pool because they typed one off the spacing grid is a dead end. */}
            {!encodable && (
              <Notice tone="warn">
                {firstIssue ?? "One of the selected pools cannot be encoded."} Go back to <b>Pools</b> — the
                row is marked.
              </Notice>
            )}
            {mixesEthWeth && (
              <Notice tone="warn">
                These pools mix native ETH and WETH. On Uniswap v4 they are different tokens: money in a WETH
                pool reaches an ETH pool only through a swap, which pays a pool fee, and an operator cannot wrap
                or unwrap. Pick pools of one kind unless you need both.
              </Notice>
            )}
            {tpl && <OperatorNote t={tpl} />}
            <TxFeedback status={{ error, reverted, receiptError, hash }} what="creating the manager" chainId={chainId} />
            {/* Succeeded, yet no deployment event from the factory in the receipt. Should not happen;
                if it does, the predicted address is exactly what must NOT be offered in its place. */}
            {isConfirmed && !createdAddress && (
              <Notice tone="warn">
                The transaction succeeded, but the new manager&apos;s address could not be read from it. Open
                the transaction to find it, or look under your managers.
              </Notice>
            )}
            {!oracle && (
              // v2.2 wires the operator price oracle at creation. Without one on this chain there is
              // nothing safe to put there: zero would leave every operator action fail-closed.
              <Notice tone="warn">
                This network has no operator price oracle deployed yet, so a manager can&apos;t be created here
                for now.
              </Notice>
            )}
            <div className="flex justify-between pt-1">
              <button className="btn-secondary" onClick={() => setStep(2)}>Back</button>
              <button
                className="btn-accent"
                disabled={
                  isPending || isConfirming || isConfirmed || count === 0 || nameTooLong || !encodable || !oracle || (isStable && ticksLoading)
                }
                onClick={deploy}
                data-testid="deploy-manager"
              >
                {isPending
                  ? "Confirm in wallet…"
                  : isConfirming
                    ? "Deploying…"
                    : isStable && ticksLoading
                      ? "Reading pool prices…"
                      : "Deploy manager"}
              </button>
            </div>
          </>
        )}

        {step === 4 && (
          <div data-testid="manager-deployed" className="flex flex-col items-center gap-3 py-4 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-full border border-accent-line bg-accent-soft text-accent">
              <CheckIcon size={30} />
            </div>
            <div className="font-display text-[18px] font-semibold">Manager deployed</div>
            {createdAddress && (
              <div className="flex items-center gap-1.5 text-[12.5px]">
                <span className="num text-tx2" data-testid="deployed-manager-address" data-address={createdAddress}>
                  {shortAddr(createdAddress)}
                </span>
                <CopyButton value={createdAddress} title="Copy manager address" />
              </div>
            )}
            {/* Someone who used the owner override paid the gas and does not own the result. The
                manager page they are about to land on renders read-only, which is baffling unsaid. */}
            {owner && address && owner.toLowerCase() !== address.toLowerCase() && (
              <div className="text-[12px] text-tx3">
                The manager NFT went to <span className="num">{shortAddr(owner)}</span> — you paid the gas,
                that address owns the funds.
              </div>
            )}
            {hash && explorer && (
              <a
                className="num text-[12px] text-accent underline underline-offset-2"
                href={`${explorer}/tx/${hash}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                View transaction
              </a>
            )}
            {/* Since v2.2 the manager is created with the chain's price oracle already connected
                (task_057), so an operator can act from the start — within the oracle's bounds. Say so,
                because the old copy told owners to connect one by hand. */}
            <div className="w-full rounded-[11px] border border-line bg-bg p-3 text-left text-[12.5px] text-tx2">
              <strong className="text-tx">Price oracle connected.</strong> Any operator you appoint is checked
              against it on every swap and add; you can change it under{" "}
              <span className="text-tx">Operators → Price oracle</span>. Your own actions as owner are not gated.
            </div>
            {tpl && <StrategyNextSteps t={tpl} />}
            <button
              className="btn-accent mt-1"
              onClick={() => { onClose(); router.push(`/manager/${chainId}/${createdAddress}${tpl ? `?strategy=${tpl.slug}` : ""}`); }}
            >
              Open manager
            </button>
          </div>
        )}
      </div>
      </div>
    </Modal>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label className="text-[12.5px] font-semibold text-tx2">{label}</label>
      {children}
    </div>
  );
}
function Row({ k, v, mono = false, truncate = false }: { k: string; v: string; mono?: boolean; truncate?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="shrink-0 text-tx3">{k}</span>
      <span className={`font-semibold text-tx${mono ? " num" : ""}${truncate ? " min-w-0 truncate" : ""}`} title={truncate ? v : undefined}>
        {v}
      </span>
    </div>
  );
}

/** One discovered pool in step 2's list. `locked`: a strategy's own pool — shown selected, not a button that toggles. */
function CandidateRow({
  c,
  chainId,
  on,
  blocked = false,
  locked = false,
  onToggle,
}: {
  c: PoolCandidate;
  chainId: number;
  on: boolean;
  blocked?: boolean;
  locked?: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      disabled={blocked || locked}
      onClick={onToggle}
      data-testid="pool-candidate"
      data-pair={`${c.symbol0}/${c.symbol1}`}
      data-fee={c.fee}
      className={`flex w-full items-center gap-3 rounded-[11px] border px-3 py-2.5 text-left transition ${
        on ? "border-accent-line bg-accent-soft" : "border-line bg-bg hover:border-line2"
      } ${blocked ? "cursor-not-allowed opacity-45 hover:border-line" : ""} ${locked ? "cursor-default" : ""}`}
    >
      <TokenGlyphStack tokens={[{ address: c.currency0, symbol: c.symbol0 ?? "?" }, { address: c.currency1, symbol: c.symbol1 ?? "?" }]} chainId={chainId} size={22} />
      <span className="font-display text-[13px] font-semibold">{c.symbol0}/{c.symbol1}</span>
      <span className="num text-[11px] text-tx3">{fmtFeePct(c.fee)}</span>
      {c.aprStale ? (
        <span className="num text-[11px] text-tx3" title={staleAprHint(c.dataAt)} data-testid="apr-stale">
          {fmtAprWindow(undefined)}
        </span>
      ) : (
        <span className="num text-[11px] text-accent">{fmtAprWindow(c.aprPct, c.aprWindowDays)}</span>
      )}
      {c.tvlUsd != null && (
        <span className="num ml-auto text-[11px] text-tx3" title="Pool TVL">
          {fmtUsd(c.tvlUsd)}
        </span>
      )}
      {locked ? (
        <span className={`${c.tvlUsd == null ? "ml-auto" : ""} rounded-full border border-accent-line px-1.5 py-px text-[10px] font-semibold text-accent`}>
          Strategy
        </span>
      ) : (
        <span className={`text-[13px] ${c.tvlUsd == null ? "ml-auto" : ""} ${on ? "text-accent" : "text-tx3"}`}>{on ? "✓" : "+"}</span>
      )}
    </button>
  );
}

// ---- task_225: a manager for a Think Tank strategy

function StrategyBanner({ t, onScratch }: { t: StrategyTemplate; onScratch: () => void }) {
  return (
    <div data-testid="strategy-banner" className="rounded-[12px] border border-accent-line bg-accent-soft px-3.5 py-3">
      <div className="text-[10.5px] font-bold uppercase tracking-[.1em] text-accent">Strategy · Depilot Think Tank</div>
      <div className="mt-1 text-[13.5px] font-semibold leading-snug text-tx">{t.title}</div>
      <div className="mt-0.5 text-[11.5px] text-tx2">
        {t.pair} · {chainName(t.chainId)} · {t.product === "stable" ? "Stable" : "Volatile"}
      </div>
      <button className="mt-2 text-[11.5px] text-tx2 underline underline-offset-2 hover:text-tx" onClick={onScratch}>
        Start from scratch instead
      </button>
    </div>
  );
}

function OperatorNote({ t }: { t: StrategyTemplate }) {
  if (!t.operator.required) {
    return (
      <Notice>
        This strategy needs no operator: once the liquidity is placed, it is left alone until the horizon ends.
      </Notice>
    );
  }
  return (
    <Notice>
      This strategy {t.operator.actions.length > 0 ? <>needs an operator to <b>{t.operator.actions.join(", ")}</b></> : "needs an operator"}.
      You appoint one after creating the manager, under <b>Operators</b>; until then you can do it yourself as owner.
      An operator cannot withdraw funds.
    </Notice>
  );
}

function StrategyNextSteps({ t }: { t: StrategyTemplate }) {
  const width = t.pools.find((p) => p.widthTicks !== null)?.widthTicks;
  return (
    <div data-testid="strategy-next" className="w-full rounded-[11px] border border-accent-line bg-accent-soft p-3 text-left text-[12.5px] text-tx2">
      <strong className="text-tx">Next, as the strategy says.</strong> Fund the manager, then place the liquidity
      as its playbook&apos;s first step describes
      {width ? <> — a range about {width} ticks wide, centred on the price</> : null}.
      {t.operator.required && <> Then appoint an operator for {t.operator.actions.join(", ") || "its actions"}.</>}{" "}
      <a className="text-accent underline underline-offset-2" href={`/strategies/${t.slug}`} target="_blank" rel="noopener noreferrer">
        Open the playbook
      </a>
    </div>
  );
}
