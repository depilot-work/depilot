import { resolvePoolApr, type PoolApr } from "@/lib/data/poolApr";
import type { GatewayPoolFacts } from "@/lib/data/exploreGateway";
import { PoolStatsRejected, type PoolCandidate, type PoolStats } from "@/lib/data/pools";
import { fmtUsd } from "@/lib/format";

// Что вообще известно про один пул — собранное из всех источников, которые могут ответить.
//
// Появилось в task_066 против конкретного дефекта: устойчивость к отказу сабграфа была написана
// дважды — в `discoverPools` (task_029) и в `/api/pool/[chainId]/[poolId]/route.ts` (task_056), — а
// страница `/pool/...`, выросшая из того же `fetchPool`, осталась без неё. В итоге на трёх сетях из
// пяти карточка пула не показывалась НИКОГДА (у них нет сабграфа в `config/subgraphs.ts`), а на
// четвёртой она 29 часов отдавала «Failed to load pool.», пока индексеры The Graph лежали, — при
// том что соседний роут в ту же секунду отвечал 200 и отдавал APR с гейтвея.
//
// Поэтому логика живёт здесь, а не у одного из потребителей: чинить дрейф копий, создавая третью
// копию, — это не чинить его. Зависимости передаются снаружи (тот же приём, что в `poolApr.ts`:
// «kept out of the route handler so it is testable without Next's cache»), потому что у роута и у
// страницы РАЗНЫЕ политики кэширования, и это единственное, что у них должно остаться разным.

/**
 * То, что известно про пул без сабграфа. Каждое поле необязательно — и это не небрежность, а суть:
 * источники знают разное, и урезанная карточка обязана показывать «—» там, где не знает, вместо
 * правдоподобного нуля.
 */
export type PoolFacts = {
  currency0?: string;
  currency1?: string;
  symbol0?: string;
  symbol1?: string;
  fee?: number;
  tickSpacing?: number;
  hooks?: string;
  tvlUsd?: number;
};

export type PoolView = {
  /** Полная запись сабграфа, либо null. Никогда не синтезируется — см. комментарий в роуте. */
  pool: PoolStats | null;
  /** Чем показать пул, когда сабграф не ответил. Отсутствует, если не знает никто. */
  facts?: PoolFacts;
  apr?: PoolApr;
  /** Сабграф упал, но что-то другое ответило. Не фатально — едет рядом с данными. */
  poolError?: string;
  /**
   * Set beside `poolError` when the index DID answer and its record was refused (task_125): the
   * page must not tell the reader the index is "not answering" when it answered a negative balance.
   */
  reason?: PoolStatsRejected["reason"];
};

export type PoolViewDeps = {
  /** Обычно `fetchPool`, обёрнутый в кэш вызывающего. Бросает — это часть его контракта. */
  loadPool: (chainId: number, poolId: string) => Promise<PoolStats | null>;
  loadGatewayAprs: (chainId: number) => Promise<Record<string, GatewayPoolFacts>>;
  /**
   * Список пулов сети из discovery. Необязателен: роут его не запрашивает, потому что его формат
   * ответа фиксирован и лишний поход наверх ему не нужен, а странице он нужен ради урезанной
   * карточки.
   */
  loadCandidates?: (chainId: number) => Promise<PoolCandidate[]>;
};

export async function loadPoolView(
  chainId: number,
  poolId: string,
  deps: PoolViewDeps,
): Promise<PoolView> {
  let pool: PoolStats | null = null;
  let poolError: string | undefined;
  let reason: PoolView["reason"];
  try {
    pool = await deps.loadPool(chainId, poolId);
  } catch (e) {
    poolError = e instanceof Error ? e.message : "pool fetch failed";
    if (e instanceof PoolStatsRejected) reason = e.reason;
  }

  const apr = await resolvePoolApr(chainId, poolId, pool, deps.loadGatewayAprs);

  // Метаданные ищутся, только когда сабграф не дал записи: если дал — она полнее по всем полям.
  //
  // Два источника, и порядок между ними важен. Список discovery богаче (он несёт `tickSpacing`,
  // восстановленный из poolId), но узок: на Ethereum он отдаёт ОДИН пул — топ по TVL, — и пула
  // конкретного менеджера в нём нет. А ведь именно этим путём сюда и приходят: карточка менеджера →
  // панель комиссий → ссылка на пул. Гейтвейная карта APR, наоборот, покрывает сотню пулов сети и
  // содержит пару и fee тем же запросом. Поэтому: сначала точный список, потом широкая карта.
  let facts: PoolFacts | undefined;
  if (!pool) {
    const wanted = poolId.toLowerCase();

    if (deps.loadCandidates) {
      try {
        const c = (await deps.loadCandidates(chainId)).find((x) => x.poolId?.toLowerCase() === wanted);
        if (c) {
          facts = {
            currency0: c.currency0,
            currency1: c.currency1,
            symbol0: c.symbol0,
            symbol1: c.symbol1,
            fee: c.fee,
            tickSpacing: c.tickSpacing,
            hooks: c.hooks,
            tvlUsd: c.tvlUsd,
          };
        }
      } catch {
        // Отказ discovery — это не отказ запроса: ниже есть второй источник, а APR и причина отказа
        // сабграфа у вызывающего уже есть.
      }
    }

    if (!facts) {
      try {
        const g = (await deps.loadGatewayAprs(chainId))[wanted];
        if (g && (g.symbol0 || g.tvlUsd !== undefined)) {
          facts = {
            currency0: g.currency0,
            currency1: g.currency1,
            symbol0: g.symbol0,
            symbol1: g.symbol1,
            // `fee` отсюда НЕ берётся намеренно. Гейтвей отдаёт эффективную комиссию, а не fee из
            // `PoolKey` (это уже разбирали в task_021): для пула USDC/USDT он вернул 9, что
            // отрисовалось бы как «0.0009 %» рядом с парой — правдоподобное и неверное число.
            // Список discovery выше несёт настоящий fee, восстановленный сопоставлением с poolId;
            // когда его нет, честнее не показать поле вовсе.
            hooks: g.hooks,
            tvlUsd: g.tvlUsd,
          };
        }
      } catch {
        // Тот же принцип: нет второго источника — значит просто нечего показать.
      }
    }
  }

  return reason ? { pool, facts, apr, poolError, reason } : { pool, facts, apr, poolError };
}

/**
 * What the pool page says under the facts when it cannot show fee history. Two different truths
 * (task_080): a chain with no analytics index at all, and a chain whose index is configured and is
 * not answering. The first is permanent, the second is a source outage, and the card used one
 * wording for both — blaming the chain for a broken index.
 */
export function feeHistoryUnavailableCopy(indexConfigured: boolean, indexFailed: boolean, reason?: PoolView["reason"]): string {
  const tail = "the fallback source reports only the last 24 hours. TVL and APR above come from that source.";
  // The third truth (task_125): the index is up and answered, with a balance no pool can have.
  // "Not answering" would send the reader to wait for a recovery that is not coming.
  if (reason === "impossible-balance")
    return "The index reports an impossible balance for this pool (a negative token amount), so its figures and fee history are not shown. TVL and APR above are from the explore gateway, which reports only the last 24 hours.";
  // The fourth (task_155): the amounts are sane, and valued at our prices they come to more than any
  // real pool holds — a token is mispriced, and the index's own USD history is no better.
  if (reason === "implausible")
    return "This pool's holdings value to an implausible TVL at current token prices (a token is mispriced), so its figures and fee history are not shown. TVL and APR above are from the explore gateway, which reports only the last 24 hours.";
  if (!indexConfigured) return `Fee history is unavailable for this chain: it has no V4 analytics index, and ${tail}`;
  return `Fee history is temporarily unavailable: this chain's V4 analytics index is ${indexFailed ? "not answering" : "not available right now"}, and ${tail}`;
}

/**
 * What the pool page says when the index failed AND no other source knows the pool. Not "Failed to
 * load pool." — that names the page as the culprit, and the page is fine (task_116). The pool may
 * well exist: on Ethereum the gateway lists the top hundred, and the manager's own pool sat just
 * below that line while the subgraph was red.
 */
export function poolUnavailableCopy(indexConfigured: boolean, reason?: PoolView["reason"]): string {
  if (reason === "impossible-balance")
    return "This pool cannot be shown: the index reports an impossible balance for it (a negative token amount), and no other source lists it.";
  if (reason === "implausible")
    return "This pool cannot be shown: its holdings value to an implausible TVL at current token prices, and no other source lists it.";
  return indexConfigured
    ? "This pool cannot be shown right now: the chain's V4 analytics index is not answering, and no other source lists it. Try again in a minute."
    : "This pool cannot be shown: the chain has no V4 analytics index, and no other source lists it.";
}

/**
 * One day's TVL in the pool page's history table. A negative day is the same accounting error
 * `fetchPool` refuses at the pool level (task_125), surfacing in a row the pool-level check does not
 * cover — the current balance can be sane while an older day's is not. "—" is "we do not know", which
 * is true; "−$51.5T" would be a well-formatted wrong number. Absent is the same "—": `fetchPool`
 * drops the day figures of an index whose current USD disagrees with our valuation (task_155).
 */
export function fmtDayTvl(tvlUsd: number | undefined): string {
  return tvlUsd !== undefined && Number.isFinite(tvlUsd) && tvlUsd >= 0 ? fmtUsd(tvlUsd) : "—";
}

/** How old the index may be before the pool page says so (seconds). Two hours: a live index is seconds behind. */
export const INDEX_AGE_NOTICE_SECONDS = 2 * 3600;

/**
 * The caption over the day table and the APR when the index behind them is not today's — or
 * undefined when it is. "data as of Sep 19, 09:49 UTC — the index is behind": the same tone as the
 * "unavailable" panel (task_080), and the one thing that stops a frozen index's yesterday reading
 * as "24h" (task_121). Takes `now` so the server render is reproducible in a test.
 */
export function indexAgeNotice(indexedAt: number | undefined, nowSeconds: number = Date.now() / 1000): string | undefined {
  if (indexedAt === undefined || nowSeconds - indexedAt <= INDEX_AGE_NOTICE_SECONDS) return undefined;
  const when = new Date(indexedAt * 1000).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  });
  return `data as of ${when} UTC — the index is behind`;
}
