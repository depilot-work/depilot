"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { fetchManagerHistoryFromApi, type ManagerHistory } from "@/lib/data/positionHistoryApi";
import { realisedYield, yieldPositions, type RealisedYield } from "@/lib/data/realisedYield";
import { poolIdOf } from "@/lib/planner/allocate";
import type { MetaGet, PriceGet } from "@/lib/valuation";
import type { ManagerPool, PoolKey, PositionView } from "@/lib/types";

// «Факт» для всего менеджера: сколько он заработал, в долларах и в годовых.
//
// ОДИН запрос на менеджера, не по одному на позицию — ключ `["managerHistory", chainId, manager]`
// тот же, что у `usePositionHistory`, поэтому React Query отдаёт обеим сторонам одну запись, и
// карточки позиций получают историю уже прогретой.
//
// Здесь запрос НЕ ручной, в отличие от `usePositionHistory`. Разница осмысленная: там ручным был
// весь путь, потому что за индексом стоит дорогой фолбэк — скан цепочки в 183 RPC-вызова на позицию.
// Индексный путь стоит один HTTP-запрос к своему же роуту, кэшированному на минуту, и без него на
// странице не может появиться главное число. Скан остаётся ручным и здесь не запускается никогда:
// не ответил индекс — показываем «—», а не жжём RPC ради плитки.

export function useRealisedYield(
  chainId: number | undefined,
  manager: Address | undefined,
  positions: readonly PositionView[] | undefined,
  get: MetaGet,
  price: PriceGet | undefined,
  info: { protocolFeeBps: number; pools: readonly ManagerPool[] } | undefined,
): { data: RealisedYield | undefined; isPending: boolean } {
  // Часы читаются на клиенте после монтирования: рендер остаётся чистым, гидрация не расходится.
  // Держать их здесь, а не у трёх вызывающих, — иначе одно и то же объяснение пришлось бы повторять
  // трижды, а вместе с ним и ошибку в нём.
  const [nowMs, setNowMs] = useState(0);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot client clock read on mount
    setNowMs(Date.now());
  }, []);

  const history = useQuery<ManagerHistory>({
    queryKey: ["managerHistory", chainId, manager],
    enabled: chainId !== undefined && manager !== undefined,
    staleTime: 60_000,
    queryFn: () => fetchManagerHistoryFromApi(chainId!, manager!),
  });

  const indexed = history.data?.source === "oracle" ? history.data.positions : undefined;

  const poolByPoolId = new Map<string, PoolKey>();
  for (const pool of info?.pools ?? []) poolByPoolId.set(poolIdOf(pool.key).toLowerCase(), pool.key);
  const items = yieldPositions(positions, indexed, poolByPoolId, (a) => get(a).decimals);

  return {
    data: realisedYield(items, (a) => price?.(a), nowMs, info?.protocolFeeBps ?? 0),
    isPending: history.isPending && history.fetchStatus !== "idle",
  };
}
