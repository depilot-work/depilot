"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { BackLink } from "@/components/BackLink";
import { isAddress, type Address } from "viem";
import { useAccount, useChainId } from "wagmi";
import { isChainDeployed, isVolatileCapable } from "@/lib/contracts";
import { useMode } from "@/mode/ModeProvider";
import { usePoolDiscovery } from "@/hooks/usePoolDiscovery";
import { usePoolsLiquidity } from "@/hooks/usePoolsLiquidity";
import { useCreateManager } from "@/hooks/useCreateManager";
import { defaultTickRange, recenterAutoRanges, type PoolCandidate } from "@/lib/data/pools";
import { poolIdOf } from "@/lib/planner/allocate";
import { track } from "@/lib/analytics";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { Notice } from "@/components/ui/Notice";
import { NoPoolsFound } from "@/components/manager/NoPoolsFound";
import {
  DiscoveryList,
  ManualPoolForm,
  MAX_POOLS,
  NameField,
  OwnerField,
  isNameTooLong,
  poolKeyOf as key,
  Section,
  SubmitPanel,
  TickInput,
  ZERO,
} from "@/components/create/CreateForm";
import { shortAddr } from "@/lib/format";
import { encodeManagerName } from "@/lib/name";
import type { PoolConfig } from "@/lib/types";

type SelectedPool = PoolCandidate & { tickLower: number; tickUpper: number; autoRange?: boolean };

export default function CreatePage() {
  const router = useRouter();
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const { mode } = useMode();
  const deployed = isChainDeployed(chainId);
  const advanced = mode === "advanced";

  const [ownerOverride, setOwnerOverride] = useState<string>("");
  const owner = (advanced && isAddress(ownerOverride) ? ownerOverride : address) as Address | undefined;

  const [name, setName] = useState<string>("");
  const nameTooLong = isNameTooLong(name);

  const [selected, setSelected] = useState<SelectedPool[]>([]);
  const discovery = usePoolDiscovery(chainId, !advanced);

  // Center each auto pool's range on its live tick — the robust fix for cross-decimal / depegged
  // pools whose price sits far from tick 0 (e.g. DAI 18 / USDT 6 trades 1:1 near tick -276324).
  const selectedPoolIds = useMemo(
    () => selected.map((s) => poolIdOf({ currency0: s.currency0, currency1: s.currency1, fee: s.fee, tickSpacing: s.tickSpacing, hooks: ZERO })),
    [selected],
  );
  const { ticks, isLoading: ticksLoading } = usePoolsLiquidity(selectedPoolIds, chainId);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- re-center ranges once the async live ticks load
    setSelected((prev) => recenterAutoRanges(prev, ticks));
  }, [ticks]);

  const pools: PoolConfig[] = useMemo(
    () =>
      selected.map((s) => ({
        key: {
          currency0: s.currency0,
          currency1: s.currency1,
          fee: s.fee,
          tickSpacing: s.tickSpacing,
          hooks: ZERO,
        },
        tickLower: s.tickLower,
        tickUpper: s.tickUpper,
      })),
    [selected],
  );

  // Universal-factory create: the predicted address binds keccak256(initData), so name + pools feed the
  // hook (not the create() call) and the prediction updates as the selection changes.
  const { predictedAddress, create, hash, isPending, isConfirming, isConfirmed, createdAddress, error, reverted } =
    useCreateManager({ owner, chainId, name: encodeManagerName(name), pools });

  // Navigate to the new manager once the tx confirms (and the created address is decoded).
  useOnConfirmed(isConfirmed && !!createdAddress, () => {
    track("create_manager", { chain_id: chainId, pool_count: selected.length, manager: createdAddress });
    router.push(`/manager/${chainId}/${createdAddress}`);
  });

  function addPool(p: PoolCandidate) {
    if (selected.length >= MAX_POOLS) return;
    if (selected.some((s) => key(s) === key(p))) return;
    // Seed with the decimal-aware default; re-centered on the live tick once it's read (see effect).
    setSelected([...selected, { ...p, ...defaultTickRange(p.tickSpacing, p.decimals0, p.decimals1), autoRange: true }]);
  }
  function removePool(i: number) {
    setSelected(selected.filter((_, idx) => idx !== i));
  }
  function patch(i: number, field: "tickLower" | "tickUpper", v: number) {
    // Hand-editing a tick opts this pool out of auto re-centering.
    setSelected(selected.map((s, idx) => (idx === i ? { ...s, [field]: v, autoRange: false } : s)));
  }

  // Block submit while the live ticks are still loading. The ranges above are seeded from
  // `defaultTickRange` and only re-centered on the real tick once that read lands, so creating in
  // the gap pins the manager — permanently, at creation — to a range around the parity tick. For a
  // cross-decimal or depegged pair that range does not contain the price, which is the exact failure
  // the re-centering exists to prevent. CreateManagerModal gates the same way.
  const canSubmit = !!owner && pools.length > 0 && !nameTooLong && !isPending && !isConfirming && !ticksLoading;

  if (!isConnected) return <Notice>Connect a wallet to create a manager.</Notice>;
  if (!deployed) return <Notice tone="warn">StableLP is not deployed on this chain.</Notice>;

  return (
    <div className="space-y-5">
      <BackLink />
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Create stable manager</h1>
        {isVolatileCapable(chainId) && (
          <Link href="/create/volatile" className="text-xs text-muted underline">
            Volatile manager →
          </Link>
        )}
      </div>

      <NameField name={name} onChange={setName} placeholder="My stable vault" />

      {advanced && <OwnerField value={ownerOverride} onChange={setOwnerOverride} connected={address} />}

      <Section title="Pools">
        <DiscoveryList
          discovery={discovery}
          advanced={advanced}
          onAdd={addPool}
          selectedKeys={selected.map(key)}
          heading="Most liquid stable pools on this chain."
          emptyState={<NoPoolsFound chainId={chainId} tried={discovery.tried} stableOnly={!advanced} />}
        />
        {advanced && <ManualPoolForm onAdd={addPool} defaultFee="500" defaultSpacing="10" />}
      </Section>

      <Section title={`Selected (${selected.length}/${MAX_POOLS})`}>
        {selected.length === 0 ? (
          <p className="text-muted">No pools selected.</p>
        ) : (
          <div className="space-y-2">
            {selected.map((s, i) => (
              <div key={key(s)} className="panel flex items-center justify-between gap-3 p-3">
                <div className="text-sm">
                  <span className="text-fg">
                    {s.symbol0 ?? shortAddr(s.currency0)}/{s.symbol1 ?? shortAddr(s.currency1)}
                  </span>
                  <span className="ml-2 text-xs text-muted">{s.fee / 10000}% · spacing {s.tickSpacing}</span>
                </div>
                <div className="flex items-center gap-2">
                  {advanced ? (
                    <>
                      <TickInput label="lower" value={s.tickLower} onChange={(v) => patch(i, "tickLower", v)} />
                      <TickInput label="upper" value={s.tickUpper} onChange={(v) => patch(i, "tickUpper", v)} />
                    </>
                  ) : (
                    <span className="num text-xs text-muted">
                      ticks {s.tickLower}…{s.tickUpper}
                    </span>
                  )}
                  <button className="btn text-danger" onClick={() => removePool(i)}>
                    ✕
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>

      <SubmitPanel
        predictedAddress={predictedAddress}
        canSubmit={canSubmit}
        onSubmit={() => create()}
        label={
          isPending
            ? "Confirm in wallet…"
            : isConfirming
              ? "Creating…"
              : ticksLoading
                ? "Reading pool prices…"
                : "Create manager"
        }
        hash={hash}
        error={error}
        reverted={reverted}
      />
    </div>
  );
}
