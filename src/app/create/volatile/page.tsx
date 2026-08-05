"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { BackLink } from "@/components/BackLink";
import { isAddress, type Address } from "viem";
import { useAccount, useChainId } from "wagmi";
import { isVolatileCapable } from "@/lib/contracts";
import { useMode } from "@/mode/ModeProvider";
import { usePoolDiscovery } from "@/hooks/usePoolDiscovery";
import { useCreateManager } from "@/hooks/useCreateManager";
import { type PoolCandidate } from "@/lib/data/pools";
import { track } from "@/lib/analytics";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { Notice } from "@/components/ui/Notice";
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
  ZERO,
} from "@/components/create/CreateForm";
import { shortAddr } from "@/lib/format";
import type { PoolConfig } from "@/lib/types";

export default function CreateVolatilePage() {
  const router = useRouter();
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const { mode } = useMode();
  const capable = isVolatileCapable(chainId);
  const advanced = mode === "advanced";

  const [ownerOverride, setOwnerOverride] = useState<string>("");
  const owner = (advanced && isAddress(ownerOverride) ? ownerOverride : address) as Address | undefined;

  const [name, setName] = useState<string>("");
  const nameTooLong = isNameTooLong(name);

  const [selected, setSelected] = useState<PoolCandidate[]>([]);
  // Volatile discovery: any hookless pair (not stable-filtered).
  const discovery = usePoolDiscovery(chainId, false);

  // Volatile init takes pool KEYS only — ranges are chosen per allocate call, so the zeroes below are
  // carried for the shared input shape and dropped by buildInitData.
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
        tickLower: 0,
        tickUpper: 0,
      })),
    [selected],
  );

  const { predictedAddress, create, hash, isPending, isConfirming, isConfirmed, createdAddress, error, reverted } =
    useCreateManager({ product: "volatile", owner, chainId, name, pools });

  useOnConfirmed(isConfirmed && !!createdAddress, () => {
    track("create_manager", { chain_id: chainId, pool_count: selected.length, manager: createdAddress });
    router.push(`/manager/${chainId}/${createdAddress}`);
  });

  function addPool(p: PoolCandidate) {
    if (selected.length >= MAX_POOLS) return;
    if (selected.some((s) => key(s) === key(p))) return;
    setSelected([...selected, p]);
  }
  function removePool(i: number) {
    setSelected(selected.filter((_, idx) => idx !== i));
  }

  const canSubmit = !!owner && pools.length > 0 && !nameTooLong && !isPending && !isConfirming;

  if (!isConnected) return <Notice>Connect a wallet to create a manager.</Notice>;
  if (!capable) return <Notice tone="warn">Volatile managers aren&apos;t deployed on this chain yet.</Notice>;

  return (
    <div className="space-y-5">
      <BackLink />
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Create volatile manager</h1>
        <Link href="/create" className="text-xs text-muted underline">
          Stable manager →
        </Link>
      </div>

      <NameField name={name} onChange={setName} placeholder="My volatile vault" />

      {advanced && <OwnerField value={ownerOverride} onChange={setOwnerOverride} connected={address} />}

      <Section title="Pools">
        <p className="mb-2 text-xs text-muted">
          Volatile pools hold many positions per pool; you set the price range per allocation, not here.
        </p>
        <DiscoveryList
          discovery={discovery}
          advanced={advanced}
          onAdd={addPool}
          selectedKeys={selected.map(key)}
          heading="Most liquid pools on this chain."
          emptyState={<p className="text-muted">No hookless pools found.</p>}
        />
        {advanced && <ManualPoolForm onAdd={addPool} defaultFee="3000" defaultSpacing="60" />}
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
                  <span className="ml-2 text-xs text-muted">
                    {s.fee / 10000}% · spacing {s.tickSpacing}
                  </span>
                </div>
                <button className="btn text-danger" onClick={() => removePool(i)}>
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
      </Section>

      <SubmitPanel
        predictedAddress={predictedAddress}
        canSubmit={canSubmit}
        onSubmit={() => create()}
        label={isPending ? "Confirm in wallet…" : isConfirming ? "Creating…" : "Create volatile manager"}
        hash={hash}
        error={error}
        reverted={reverted}
      />
    </div>
  );
}
