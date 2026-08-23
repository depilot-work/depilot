import type { Address } from "viem";
import type { PositionHistory } from "@/lib/data/positionHistory";
import { valueUsd } from "@/lib/pricing/usd";

// Сколько менеджер заработал НА САМОМ ДЕЛЕ — «факт» из пары «план и факт».
//
// Продукт до сих пор показывал доходность тремя числами, и все три были планом или почти планом:
// плитка «Avg APR» и APR на карточке позиции — это fee-APR ПУЛА (сколько пул платит сейчас, а не
// сколько получили вы), а `~APR` внутри картинки NFT считается он-чейн от НЕСОБРАННЫХ комиссий и
// падает почти в ноль сразу после каждого сбора. Ни одно из трёх не отвечало на вопрос «сколько я
// уже заработал».
//
// Здесь считается ровно он. Числитель — свои комиссии, собранные плюс ещё не собранные. Знаменатель —
// то, что было внесено. Аннуализация — по возрасту каждой позиции отдельно, ровно тем же способом,
// каким это делает дескриптор он-чейн (`WalletPositionDescriptor.sol:80`): Σ(feeUsdᵢ · год / возрастᵢ)
// ÷ Σ principalUsdᵢ. Совпадение метода намеренное: два числа про одно и то же не должны считаться
// по-разному, иначе мы просто добавим четвёртое расхождение к трём имеющимся.
//
// Модуль чистый и без сети — как `poolApr.ts` и `valuation.ts`, и по той же причине: политику чисел
// проверяют тесты, а не прод.

/** Одна позиция со всем, что нужно, чтобы посчитать по ней факт. */
export type YieldPosition = {
  currency0: Address;
  currency1: Address;
  decimals0: number;
  decimals1: number;
  /** Несобранные комиссии, как их отдаёт он-чейн прямо сейчас. */
  fees0: bigint;
  fees1: bigint;
  /** Unix-секунды. */
  openedAt: number;
  /** Индексированная история этой позиции. Отсутствует — значит индекс о ней не знает. */
  history?: PositionHistory;
};

export type RealisedYield = {
  /** Заработанные комиссии в USD: собранные + ещё не собранные, по сегодняшним ценам. */
  feesUsd: number;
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
  /**
   * Показанное число — НИЖНЯЯ ГРАНИЦА, часть заработанного в учёт не попала.
   *
   * `recenter` и `reinvest` реализуют накопленные комиссии (иначе они не могут снять ликвидность),
   * но событий с суммами не эмитят: у `recenter` в логе только новые границы, у `reinvest` — только
   * добавленная ликвидность. Значит эти комиссии не попадают ни в `lifetimeFees`, ни в несобранные,
   * и исчезают из учёта навсегда. Замерено на боевом менеджере `arb-vol`: $0.1608 за 48 часов против
   * $0.0915 видимых — скрыто больше, чем показано
   * (`qa-workspace/quality/findings/2026-08-22-recenter-erases-lifetime-fees.md`, S2).
   *
   * Чинится в контрактах (`uniswap-smart-wallet/tasks/task_047`), и только для менеджеров,
   * задеплоенных после фикса: они EIP-1167 клоны без апгрейда. До тех пор число честнее показывать
   * со знаком «не меньше», чем уверенно и неправильно. Когда фикс доедет, события появятся, флаг
   * перестанет выставляться сам — правки UI не потребуется.
   */
  lowerBound: boolean;
  /** Сколько позиций вошло в расчёт. Ноль означает «считать было не по чему». */
  positions: number;
};

/** Год в секундах — тот же множитель, что у `feeAprFromDaily` (365 дней). */
const YEAR_SEC = 365 * 24 * 60 * 60;

/**
 * Событие, реализующее комиссии, но не сообщающее сколько.
 *
 * Проверяется наличие такого события ВООБЩЕ, а не «после последнего сбора»: пропавшая сумма пропала
 * навсегда, и более поздний честный `fees` её не возвращает.
 */
const SILENTLY_REALISES = new Set(["recenter", "reinvest"]);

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
 * тесты не зависели от часов, и чтобы рендер оставался чистым.
 */
export function realisedYield(
  positions: readonly YieldPosition[] | undefined,
  price: (a: Address) => number | undefined,
  now: number,
): RealisedYield | undefined {
  if (!positions || positions.length === 0) return undefined;

  let feesUsd = 0;
  let annualisedUsd = 0; // Σ feeUsdᵢ · год / возрастᵢ
  let principalUsd = 0;
  let sinceSec: number | undefined;
  let lowerBound = false;

  for (const p of positions) {
    const collected =
      usd(p.history?.lifetimeFees0 ?? 0n, p.currency0, p.decimals0, price) +
      usd(p.history?.lifetimeFees1 ?? 0n, p.currency1, p.decimals1, price);
    const uncollected =
      usd(p.fees0, p.currency0, p.decimals0, price) + usd(p.fees1, p.currency1, p.decimals1, price);
    const earned = collected + uncollected;
    feesUsd += earned;

    if (p.history?.events.some((e) => SILENTLY_REALISES.has(e.kind))) lowerBound = true;

    if (p.openedAt > 0 && (sinceSec === undefined || p.openedAt < sinceSec)) sinceSec = p.openedAt;

    // Знаменатель и аннуализация — только по позициям, где известно И вложенное, И возраст. Позиция
    // без `entry` вносит свои комиссии в сумму долларов (они реальны и посчитаны), но не участвует в
    // проценте: иначе процент считался бы от неполного знаменателя и оказался бы завышен.
    const entry = p.history?.entry;
    const elapsedSec = p.openedAt > 0 ? now / 1000 - p.openedAt : 0;
    if (!entry || elapsedSec <= 0) continue;

    const principal =
      usd(entry.amount0, p.currency0, p.decimals0, price) + usd(entry.amount1, p.currency1, p.decimals1, price);
    if (principal <= 0) continue;

    principalUsd += principal;
    annualisedUsd += (earned * YEAR_SEC) / elapsedSec;
  }

  const pct =
    principalUsd > 0 && Number.isFinite(annualisedUsd) ? (annualisedUsd / principalUsd) * 100 : undefined;

  return {
    feesUsd,
    ...(pct !== undefined ? { pct } : {}),
    ...(sinceSec !== undefined ? { sinceMs: sinceSec * 1000 } : {}),
    lowerBound,
    positions: positions.length,
  };
}
