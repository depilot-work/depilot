"use client";

import Link from "next/link";
import { useEffect, useMemo } from "react";
import type { Address } from "viem";
import { useAccount } from "wagmi";
import { useManagerInfo } from "@/hooks/useManagerInfo";
import { usePortfolio } from "@/hooks/usePortfolio";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { useFeeActions } from "@/hooks/useFeeActions";
import { useManagerNft } from "@/hooks/useManagerNft";
import { useSetDescriptor } from "@/hooks/useSetDescriptor";
import { ManagerNav } from "@/components/ManagerNav";
import { ManagerNft } from "@/components/ManagerNft";
import { Copyable, CopyButton } from "@/components/CopyButton";
import { useMode } from "@/mode/ModeProvider";
import { deploymentAddresses, isChainDeployed } from "@/lib/contracts";
import { fmtAmount, fmtUsd, inRange, shortAddr, stableToUsd } from "@/lib/format";
import { poolIdOf, type AllocLeg } from "@/lib/planner/allocate";
import type { PoolConfig, PositionView } from "@/lib/types";

export default function ManagerPage({
  params,
}: {
  params: { chainId: string; address: string };
}) {
  const chainId = Number(params.chainId);
  const manager = params.address as Address;
  const { mode } = useMode();
  const deployed = isChainDeployed(chainId);

  const { address } = useAccount();
  const { data: info, isLoading: infoLoading } = useManagerInfo(manager, chainId);
  const { data: positions, isLoading: posLoading, refetch } = usePortfolio(manager, chainId);
  const fees = useFeeActions(manager, chainId);
  const nft = useManagerNft(manager, chainId);
  const setDesc = useSetDescriptor(manager, chainId);

  const isOwner = !!address && !!info && address.toLowerCase() === info.owner.toLowerCase();
  const descriptorAddr = deploymentAddresses(chainId).descriptor as Address | undefined;
  const descriptorConnected =
    !!descriptorAddr && !!nft.descriptor && nft.descriptor.toLowerCase() === descriptorAddr.toLowerCase();

  // Refresh the artwork once a descriptor connection confirms.
  useEffect(() => {
    if (setDesc.isConfirmed) nft.refetch();
  }, [setDesc.isConfirmed]); // eslint-disable-line react-hooks/exhaustive-deps

  // Refresh the portfolio once a claim/reinvest confirms.
  useEffect(() => {
    if (fees.isConfirmed) refetch();
  }, [fees.isConfirmed]); // eslint-disable-line react-hooks/exhaustive-deps

  // One multicall for every currency we render (managed stables + position pairs).
  const allCurrencies = useMemo(() => {
    const set = new Set<string>();
    info?.managedStables.forEach((c) => set.add(c.toLowerCase()));
    positions?.forEach((p) => {
      set.add(p.key.currency0.toLowerCase());
      set.add(p.key.currency1.toLowerCase());
    });
    return [...set] as Address[];
  }, [info, positions]);
  const { get } = useTokenMetas(allCurrencies, chainId);

  if (!deployed) {
    return <div className="panel p-6 text-warn">StableLP is not deployed on this chain.</div>;
  }

  return (
    <div className="space-y-5">
      <Link href="/" className="text-xs text-muted hover:text-fg">
        ← all managers
      </Link>
      <ManagerNav base={`/manager/${chainId}/${manager}`} />

      {/* Header */}
      <div className="panel flex items-start gap-4 p-4">
        {nft.image && <ManagerNft image={nft.image} name={nft.name} size={96} />}
        <div className="min-w-0 flex-1">
          <div className="num flex items-center gap-1 text-fg">
            <span className="truncate">{manager}</span>
            <CopyButton value={manager} title="Copy manager address" />
          </div>
          {infoLoading ? (
            <div className="mt-2 text-muted">loading…</div>
          ) : info ? (
            <div className="mt-2 grid grid-cols-2 gap-2 text-sm">
              <Field label="Owner" value={<Copyable value={info.owner}>{shortAddr(info.owner)}</Copyable>} />
              <Field label="Pools" value={String(info.pools.length)} />
            </div>
          ) : null}

          {/* NFT descriptor: owner can wire the on-chain artwork descriptor (address from deployments.json). */}
          {descriptorAddr && (
            <div className="mt-3 flex items-center gap-2 text-xs">
              {descriptorConnected ? (
                <span className="text-muted">✓ NFT descriptor connected</span>
              ) : isOwner ? (
                <>
                  <button
                    className="btn btn-accent text-xs"
                    disabled={setDesc.isPending || setDesc.isConfirming}
                    onClick={() => setDesc.setDescriptor(descriptorAddr)}
                  >
                    {setDesc.isPending ? "Confirm in wallet…" : setDesc.isConfirming ? "Connecting…" : "Connect NFT descriptor"}
                  </button>
                  {setDesc.error && <span className="text-danger">{(setDesc.error as Error).message}</span>}
                </>
              ) : (
                <span className="text-muted">No NFT descriptor (owner can connect one)</span>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Configured pools (Advanced) */}
      {mode === "advanced" && !!info?.pools.length && (
        <section>
          <h2 className="mb-2 text-sm font-semibold text-muted">Configured pools ({info.pools.length})</h2>
          <div className="panel divide-y divide-border">
            {info.pools.map((pc, i) => (
              <PoolRow key={i} pc={pc} chainId={chainId} get={get} />
            ))}
          </div>
        </section>
      )}

      {/* Idle balances */}
      <section>
        <h2 className="mb-2 text-sm font-semibold text-muted">Idle balances</h2>
        <div className="panel divide-y divide-border">
          {info?.managedStables.length ? (
            info.managedStables.map((c, i) => {
              const m = get(c);
              const bal = info.idleBalances[i];
              return (
                <Row key={c} cells={[
                  m.symbol,
                  <span key="b" className="num">{fmtAmount(bal, m.decimals, 2)}</span>,
                  <span key="u" className="num text-muted">{fmtUsd(stableToUsd(bal, m.decimals))}</span>,
                ]} />
              );
            })
          ) : (
            <div className="p-4 text-muted">{infoLoading ? "loading…" : "no managed stables"}</div>
          )}
        </div>
      </section>

      {/* Positions */}
      <section>
        <h2 className="mb-2 text-sm font-semibold text-muted">
          Open positions {positions ? `(${positions.length})` : ""}
        </h2>
        <div className="panel overflow-x-auto">
          {posLoading ? (
            <div className="p-4 text-muted">loading…</div>
          ) : positions?.length ? (
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted">
                <tr className="border-b border-border">
                  <th className="p-3">Pair</th>
                  <th className="p-3">Range</th>
                  <th className="p-3 text-right">Principal</th>
                  <th className="p-3 text-right">Fees</th>
                  {mode === "advanced" && <th className="p-3 text-right">Liquidity</th>}
                  {mode === "advanced" && <th className="p-3">Ticks</th>}
                  {mode === "advanced" && <th className="p-3">Salt / poolId</th>}
                  {!!address && <th className="p-3 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {positions.map((p) => (
                  <PositionRow
                    key={p.salt}
                    p={p}
                    chainId={chainId}
                    manager={manager}
                    get={get}
                    advanced={mode === "advanced"}
                    showActions={!!address}
                    busy={fees.isPending || fees.isConfirming}
                    onClaim={() => fees.claimFees(p.salt)}
                    onReinvest={() => fees.reinvest(legFromFees(p))}
                  />
                ))}
              </tbody>
            </table>
          ) : (
            <div className="p-4 text-muted">no open positions</div>
          )}
        </div>
      </section>
    </div>
  );
}

// Reinvest the position's uncollected fees: amounts bound the add to what's realizable.
function legFromFees(p: PositionView): AllocLeg {
  return {
    poolId: p.salt,
    zeroForOne: false,
    swapAmountIn: 0n,
    swapPriceLimit: 0n,
    amount0Desired: p.fees0,
    amount1Desired: p.fees1,
    minLiquidity: 0n,
  };
}

function PositionRow({
  p,
  chainId,
  manager,
  get,
  advanced,
  showActions,
  busy,
  onClaim,
  onReinvest,
}: {
  p: PositionView;
  chainId: number;
  manager: Address;
  get: (a: Address) => { symbol: string; decimals: number };
  advanced: boolean;
  showActions: boolean;
  busy: boolean;
  onClaim: () => void;
  onReinvest: () => void;
}) {
  const t0 = get(p.key.currency0);
  const t1 = get(p.key.currency1);
  const ok = inRange(p);
  return (
    <tr className="border-b border-border/50">
      <td className="p-3">
        <Link
          href={`/position/${chainId}/${manager}/${p.salt}`}
          target="_blank"
          className="text-fg hover:text-accent hover:underline"
        >
          {t0.symbol}/{t1.symbol}
        </Link>
        <span className="ml-1 text-xs text-muted">{p.key.fee / 10000}%</span>
      </td>
      <td className="p-3">
        <span className={ok ? "text-up" : "text-down"}>{ok ? "in range" : "out of range"}</span>
      </td>
      <td className="num p-3 text-right">
        {fmtAmount(p.amount0, t0.decimals, 2)} {t0.symbol}
        <br />
        {fmtAmount(p.amount1, t1.decimals, 2)} {t1.symbol}
      </td>
      <td className="num p-3 text-right text-muted">
        {fmtAmount(p.fees0, t0.decimals, 4)} {t0.symbol}
        <br />
        {fmtAmount(p.fees1, t1.decimals, 4)} {t1.symbol}
      </td>
      {advanced && <td className="num p-3 text-right">{p.liquidity.toString()}</td>}
      {advanced && (
        <td className="num p-3">
          {p.tickLower} … {p.tickUpper}
        </td>
      )}
      {advanced && (
        <td className="num p-3 text-xs text-muted">
          <span className="inline-flex items-center gap-1">
            <Link href={`/position/${chainId}/${manager}/${p.salt}`} target="_blank" className="hover:text-accent">
              {shortAddr(p.salt, 10, 6)}
            </Link>
            <CopyButton value={p.salt} title="Copy salt" />
          </span>
        </td>
      )}
      {showActions && (
        <td className="p-3 text-right">
          <div className="flex justify-end gap-1">
            <button className="btn text-xs" disabled={busy} onClick={onClaim} title="Harvest fees to idle">
              Claim
            </button>
            <button
              className="btn text-xs"
              disabled={busy || (p.fees0 === 0n && p.fees1 === 0n)}
              onClick={onReinvest}
              title="Compound fees back into the position"
            >
              Reinvest
            </button>
          </div>
        </td>
      )}
    </tr>
  );
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <div className="text-xs text-muted">{label}</div>
      <div className="num text-fg">{value}</div>
    </div>
  );
}

// One configured pool → opens the standalone pool card in a new tab.
function PoolRow({
  pc,
  chainId,
  get,
}: {
  pc: PoolConfig;
  chainId: number;
  get: (a: Address) => { symbol: string; decimals: number };
}) {
  const poolId = poolIdOf(pc.key);
  const t0 = get(pc.key.currency0);
  const t1 = get(pc.key.currency1);
  return (
    <div className="flex items-center justify-between gap-3 p-3 text-sm">
      <Link href={`/pool/${chainId}/${poolId}`} target="_blank" className="text-fg hover:text-accent hover:underline">
        {t0.symbol}/{t1.symbol}
        <span className="ml-2 text-xs text-muted">
          {pc.key.fee / 10000}% · spacing {pc.key.tickSpacing} · ticks {pc.tickLower}…{pc.tickUpper}
        </span>
      </Link>
      <span className="num inline-flex items-center gap-1 text-xs text-muted">
        {shortAddr(poolId, 10, 6)}
        <CopyButton value={poolId} title="Copy poolId" />
      </span>
    </div>
  );
}

function Row({ cells }: { cells: React.ReactNode[] }) {
  return (
    <div className="grid grid-cols-3 gap-2 p-3">
      {cells.map((c, i) => (
        <div key={i} className={i === 0 ? "text-fg" : "text-right"}>
          {c}
        </div>
      ))}
    </div>
  );
}
