import type { Address } from "viem";
import { splitLives } from "@/lib/data/historyLives";
import type { HistoryEvent, PositionHistory } from "@/lib/data/positionHistory";
import { valueUsd } from "@/lib/pricing/usd";
import type { PoolKey, PositionView } from "@/lib/types";

// Сколько менеджер заработал НА САМОМ ДЕЛЕ — «факт» из пары «план и факт».
//
// Продукт до сих пор показывал доходность тремя числами, и все три были планом или почти планом:
// плитка «Avg APR» и APR на карточке позиции — это fee-APR ПУЛА (сколько пул платит сейчас, а не
// сколько получили вы), а `~APR` внутри картинки NFT считается он-чейн от НЕСОБРАННЫХ комиссий и
// падает почти в ноль сразу после каждого сбора. Ни одно из трёх не отвечало на вопрос «сколько я
// уже заработал».
//
// Здесь считается ровно он. Числитель — свои комиссии, собранные плюс ещё не собранные, ЗА ВЫЧЕТОМ
// протокольной доли. Знаменатель — то, что было внесено. Аннуализация — по возрасту каждой позиции
// отдельно, ровно тем же способом, каким это делает дескриптор он-чейн
// (`WalletPositionDescriptor.sol:80`): Σ(feeUsdᵢ · год / возрастᵢ) ÷ Σ principalUsdᵢ. Совпадение
// метода намеренное: два числа про одно и то же не должны считаться по-разному, иначе мы просто
// добавим четвёртое расхождение к трём имеющимся.
//
// Модуль чистый и без сети — как `poolApr.ts` и `valuation.ts`, и по той же причине: политику чисел
// проверяют тесты, а не прод.

/** Одна позиция со всем, что нужно, чтобы посчитать по ней факт. */
export type YieldPosition = {
  currency0: Address;
  currency1: Address;
  decimals0: number;
  decimals1: number;
  /** Несобранные комиссии, как их отдаёт он-чейн прямо сейчас. У закрытой позиции — ноль. */
  fees0: bigint;
  fees1: bigint;
  /** Unix-секунды. */
  openedAt: number;
  /** Индексированная история этой позиции. Отсутствует — значит индекс о ней не знает. */
  history?: PositionHistory;
};

export type RealisedYield = {
  /**
   * «Заработано» — то, что осталось у пользователя: валовые комиссии за вычетом протокольной доли.
   *
   * Именно это число показывается как Earned. Валовое было бы обещанием, которого продукт не даёт:
   * 10 % уходят в казну и до пользователя не доходят — FAQ говорит это прямым текстом, а модалка
   * сбора считала долю уже давно; не считала только эта цифра.
   */
  feesUsd: number;
  /** До вычета доли: `unclaimedUsd + collectedUsd`. */
  grossUsd: number;
  /** Протокольная доля от валового — та строка, которой на экране не было вовсе. */
  protocolFeeUsd: number;
  /** Несобранное, валовое: лежит в позициях прямо сейчас. */
  unclaimedUsd: number;
  /** Уже реализованное и записанное событиями с суммами, валовое. */
  collectedUsd: number;
  /**
   * Сколько операций реализовали комиссии, не сообщив сколько.
   *
   * `recenter` и `reinvest` обязаны реализовать накопленное, чтобы двинуть ликвидность, но событий с
   * суммами не эмитят: у `recenter` в логе только новые границы, у `reinvest` — только добавленная
   * ликвидность. Эти комиссии не попадают ни в `lifetimeFees`, ни в несобранные, и исчезают из учёта
   * навсегда. Замерено на боевом `arb-vol`: $0.1608 за 48 часов против $0.0915 видимых — скрыто
   * больше, чем показано (`qa-workspace/quality/findings/2026-08-22-recenter-erases-lifetime-fees.md`,
   * S2; чинится в `uniswap-smart-wallet/tasks/task_047`).
   *
   * Считается по ОТСУТСТВИЮ сумм у события, а не по его виду. Это важно: когда суммы начнут
   * приходить — из контрактов или из граббера, — счётчик обнулится сам, пометка «≥» исчезнет, и
   * править UI не придётся.
   */
  silentOps: number;
  /**
   * Те же комиссии в годовых от вложенного, или `undefined`, когда знаменателя нет.
   *
   * `undefined` здесь — полноценный ответ «мы не знаем», а не ноль: `entry` отсутствует, когда цену
   * на блоке открытия взять не удалось, и это прямо оговорено в типе `OraclePosition`. Подставить
   * сюда ноль значило бы превратить «не знаем» в уверенно неверное утверждение — тот самый дефект,
   * ради которого в task_056 завели два раздельных флага вместо одного.
   */
  pct?: number;
  /** Самая старая позиция, unix-миллисекунды. То, с какого дня считается «заработано». */
  sinceMs?: number;
  /** Показанное число — НИЖНЯЯ ГРАНИЦА: `silentOps > 0`, часть заработанного в учёт не попала. */
  lowerBound: boolean;
  /** Сколько позиций вошло в расчёт. Ноль означает «считать было не по чему». */
  positions: number;
};

/** Год в секундах — тот же множитель, что у `feeAprFromDaily` (365 дней). */
const YEAR_SEC = 365 * 24 * 60 * 60;

/** Операции, которые реализуют комиссии как побочный эффект движения ликвидности. */
const REALISES_FEES = new Set(["recenter", "reinvest"]);

/**
 * Сколько событий реализовали комиссии и не сказали сколько.
 *
 * Проверяется по всей истории, а не «после последнего сбора»: пропавшая сумма пропала навсегда, и
 * более поздний честный `fees` её не возвращает.
 *
 * С v2.1.0 (контракты, task_047) `recenter` и `reinvest` эмитят `FeesCollected` с суммами в той же
 * транзакции, и индекс отдаёт его отдельным `fees` рядом. Такая операция ничего не спрятала, и до
 * task_184 она всё равно ставила «≥» у каждого менеджера, который хоть раз делал recenter. Пара
 * ищется по транзакции, а где её нет (индексы) — по времени блока. Без времени пары не найти, и
 * операция остаётся молчаливой: лишний «≥» лучше пропущенного.
 */
function silentCount(events: readonly HistoryEvent[]): number {
  const sameTx = (a: HistoryEvent, b: HistoryEvent) =>
    a.tx !== undefined && b.tx !== undefined ? a.tx === b.tx : a.time !== undefined && a.time === b.time;
  return events.filter(
    (e) =>
      REALISES_FEES.has(e.kind) &&
      e.fees0 === undefined &&
      e.fees1 === undefined &&
      !events.some((f) => f.kind === "fees" && sameTx(f, e)),
  ).length;
}

const usd = (raw: bigint, token: Address, decimals: number, price: (a: Address) => number | undefined): number => {
  const p = price(token);
  // Цена неизвестна → ноль, а не $1: то же правило, что в `amountUsd` (`valuation.ts:14`). Наивная
  // модель «токен = доллар» на волатильной ноге даёт вклад, которого нет.
  return p !== undefined ? valueUsd(raw, decimals, p) : 0;
};

/**
 * Факт по набору позиций одного менеджера — или по одной, если передать её одну.
 *
 * `price` — тот же геттер, что у остальной страницы (`usePricesUsd`). `now` инъектируется, чтобы
 * тесты не зависели от часов, и чтобы рендер оставался чистым. `protocolFeeBps` — живая ставка
 * менеджера (`ManagerView.protocolFeeBps`), а не константа: у разных менеджеров она может отличаться.
 *
 * Точность вычета. On-chain `_skimFee` округляет долю ВВЕРХ по каждой валюте на каждой операции,
 * поэтому реально удержано на несколько базовых единиц больше расчётного. На уровне долларов это
 * пыль, и гоняться за ней здесь нечем: суммы отдельных операций нам всё равно не видны.
 */
export function realisedYield(
  positions: readonly YieldPosition[] | undefined,
  price: (a: Address) => number | undefined,
  now: number,
  protocolFeeBps: number,
): RealisedYield | undefined {
  if (!positions || positions.length === 0) return undefined;

  // Мусорная ставка не должна превращаться в отрицательное «заработано» или в подарок сверху.
  const bps = Number.isFinite(protocolFeeBps) ? Math.min(Math.max(protocolFeeBps, 0), 10_000) : 0;
  const keep = (10_000 - bps) / 10_000;

  let unclaimedUsd = 0;
  let collectedUsd = 0;
  let annualisedUsd = 0; // Σ netFeeUsdᵢ · год / возрастᵢ
  let principalUsd = 0;
  let sinceSec: number | undefined;
  let silentOps = 0;

  for (const p of positions) {
    const collected =
      usd(p.history?.lifetimeFees0 ?? 0n, p.currency0, p.decimals0, price) +
      usd(p.history?.lifetimeFees1 ?? 0n, p.currency1, p.decimals1, price);
    const uncollected =
      usd(p.fees0, p.currency0, p.decimals0, price) + usd(p.fees1, p.currency1, p.decimals1, price);
    collectedUsd += collected;
    unclaimedUsd += uncollected;

    silentOps += p.history ? silentCount(p.history.events) : 0;

    if (p.openedAt > 0 && (sinceSec === undefined || p.openedAt < sinceSec)) sinceSec = p.openedAt;

    // Знаменатель и аннуализация — только по позициям, где известно И вложенное, И возраст. Позиция
    // без `entry` вносит свои комиссии в сумму долларов (они реальны и посчитаны), но не участвует в
    // проценте: иначе процент считался бы от неполного знаменателя и оказался бы завышен. По той же
    // причине сюда не попадают закрытые позиции — вызывающий не передаёт им `entry`, потому что
    // момент закрытия неизвестен, а `now` в качестве конца срока растянул бы возраст и занизил
    // процент.
    const entry = p.history?.entry;
    const elapsedSec = p.openedAt > 0 ? now / 1000 - p.openedAt : 0;
    if (!entry || elapsedSec <= 0) continue;

    const principal =
      usd(entry.amount0, p.currency0, p.decimals0, price) + usd(entry.amount1, p.currency1, p.decimals1, price);
    if (principal <= 0) continue;

    principalUsd += principal;
    // В процент годовых идёт ЧИСТОЕ: он должен быть сопоставим с тем, что пользователь получит, а не
    // с тем, что заработала позиция до вычета доли.
    annualisedUsd += ((collected + uncollected) * keep * YEAR_SEC) / elapsedSec;
  }

  const grossUsd = unclaimedUsd + collectedUsd;
  const pct =
    principalUsd > 0 && Number.isFinite(annualisedUsd) ? (annualisedUsd / principalUsd) * 100 : undefined;

  return {
    feesUsd: grossUsd * keep,
    grossUsd,
    protocolFeeUsd: grossUsd * (1 - keep),
    unclaimedUsd,
    collectedUsd,
    silentOps,
    ...(pct !== undefined ? { pct } : {}),
    ...(sinceSec !== undefined ? { sinceMs: sinceSec * 1000 } : {}),
    lowerBound: silentOps > 0,
    positions: positions.length,
  };
}

/**
 * Разбор «заработано», округлённый до центов так, чтобы числа на экране сходились.
 *
 * Округлять каждую строку независимо от итога — верный способ напечатать «$0.04 + $0.05 − $0.01» под
 * заголовком «$0.09» (замерено на боевой позиции: 0.04090 + 0.05393 − 0.00948 = 0.08535). Ни одно из
 * четырёх чисел при этом не врёт по отдельности, но вместе они врут, а читатель, который проверил
 * арифметику и нашёл её неверной, дальше не поверит и остальной карточке. То же правило и по той же
 * причине действует в `charts/diverging.ts`: сначала центы, потом всё, что из них выводится.
 *
 * Поэтому итог здесь ВЫВОДИТСЯ ИЗ СТРОК, а не округляется отдельно. Цена — до цента расхождения с
 * точным значением; она того стоит.
 */
export function earnedRows(y: RealisedYield | undefined):
  | { unclaimed: number; collected: number; protocolFee: number; net: number }
  | undefined {
  if (!y) return undefined;
  const cents = (n: number) => Math.round(n * 100) / 100;
  const unclaimed = cents(y.unclaimedUsd);
  const collected = cents(y.collectedUsd);
  const protocolFee = cents(y.protocolFeeUsd);
  return { unclaimed, collected, protocolFee, net: cents(unclaimed + collected - protocolFee) };
}

/**
 * Только итог из {@link earnedRows}, примитивом.
 *
 * Шапка менеджера и карточка в списке разбора не показывают, но обязаны печатать ТО ЖЕ число, что
 * карточка позиции, — у менеджера с одной позицией они стоят на одном экране, и расхождение в цент
 * было бы ровно тем, против чего вся эта задача. Примитив, а не объект, намеренно: вызов функции,
 * возвращающей объект, в теле компонента выбивает его из компиляции React Compiler (task_037).
 */
export const earnedNetUsd = (y: RealisedYield | undefined): number | undefined => earnedRows(y)?.net;

/**
 * Позиции менеджера в том виде, в каком их считает {@link realisedYield}: живые из линзы плюс
 * закрытые из индекса.
 *
 * Закрытые — не педантизм. `_pullLiquidity` удаляет запись, когда ликвидность дошла до нуля, поэтому
 * линза о них не знает вовсе; считать «заработано» только по живым значило бы терять всё, что
 * менеджер собрал и потом закрыл, — молча и навсегда. У боевого `arb-vol` таких позиций шесть из
 * десяти.
 *
 * Что у закрытой позиции берётся, а что нет:
 *  · несобранных комиссий у неё нет по определению — их забрали при закрытии;
 *  · `entry` намеренно отбрасывается: момент закрытия нигде не записан, а `now` в роли конца срока
 *    растянул бы возраст и занизил процент годовых. Правило «нет `entry` — нет процента» уже есть, и
 *    здесь оно даёт ровно нужное: деньги в сумму входят, в процент — нет;
 *  · без пула её посчитать нечем: адреса валют и их decimals живут в конфиге менеджера. Пул мог быть
 *    выведен из конфига — тогда позиция пропускается, и это честнее, чем оценить её в доллар за токен.
 */
export function yieldPositions(
  live: readonly PositionView[] | undefined,
  indexed: Record<string, PositionHistory> | undefined,
  poolByPoolId: ReadonlyMap<string, PoolKey>,
  decimalsOf: (a: Address) => number,
): YieldPosition[] {
  const out: YieldPosition[] = [];
  for (const p of live ?? []) {
    const h = indexed?.[p.salt.toLowerCase()];
    const lives = h ? splitLives(h, Number(p.openedAt)) : undefined;
    const tokens = {
      currency0: p.key.currency0,
      currency1: p.key.currency1,
      decimals0: decimalsOf(p.key.currency0),
      decimals1: decimalsOf(p.key.currency1),
    };
    out.push({
      ...tokens,
      fees0: p.fees0,
      fees1: p.fees1,
      openedAt: Number(p.openedAt),
      ...(lives ? { history: lives.current } : {}),
    });
    // Прошлые открытия того же salt (task_184) считаются как закрытая позиция: их комиссии
    // заработаны, а процента по ним нет. Без этого они либо пропадали, либо — как было — делились
    // на возраст текущего открытия и завышали процент годовых.
    const earlier = lives?.earlier;
    if (earlier && (earlier.lifetimeFees0 !== 0n || earlier.lifetimeFees1 !== 0n)) {
      out.push({ ...tokens, fees0: 0n, fees1: 0n, openedAt: earlier.openedAt ?? 0, history: earlier });
    }
  }

  const open = new Set((live ?? []).map((p) => p.salt.toLowerCase()));
  for (const [salt, h] of Object.entries(indexed ?? {})) {
    if (open.has(salt)) continue;
    if (h.lifetimeFees0 === 0n && h.lifetimeFees1 === 0n) continue;
    const key = h.poolId ? poolByPoolId.get(h.poolId.toLowerCase()) : undefined;
    if (!key) continue;
    const { entry: _closed, ...withoutEntry } = h;
    out.push({
      currency0: key.currency0,
      currency1: key.currency1,
      decimals0: decimalsOf(key.currency0),
      decimals1: decimalsOf(key.currency1),
      fees0: 0n,
      fees1: 0n,
      openedAt: h.openedAt ?? 0,
      history: withoutEntry,
    });
  }
  return out;
}
