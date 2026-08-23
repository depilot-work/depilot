"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { fetchManagerHistoryFromApi, saltKey, type ManagerHistory } from "@/lib/data/positionHistoryApi";
import { realisedYield, type RealisedYield, type YieldPosition } from "@/lib/data/realisedYield";
import type { MetaGet, PriceGet } from "@/lib/valuation";
import type { PositionView } from "@/lib/types";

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

  const items: YieldPosition[] = (positions ?? []).map((p) => {
    const h = indexed?.[saltKey(p.salt)];
    return {
      currency0: p.key.currency0,
      currency1: p.key.currency1,
      decimals0: get(p.key.currency0).decimals,
      decimals1: get(p.key.currency1).decimals,
      fees0: p.fees0,
      fees1: p.fees1,
      openedAt: Number(p.openedAt),
      ...(h ? { history: h } : {}),
    };
  });

  return {
    data: realisedYield(items, (a) => price?.(a), nowMs),
    isPending: history.isPending && history.fetchStatus !== "idle",
  };
}
