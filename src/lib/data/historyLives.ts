import type { HistoryEvent, PositionHistory } from "@/lib/data/positionHistory";

// Одна запись индекса на salt — это иногда несколько позиций подряд (task_184).
//
// Когда ликвидность позиции доходит до нуля, контракт удаляет её запись (`_pullLiquidity`), и тот же
// salt можно открыть заново: у Stable это любое «вывел всё → вложил снова» в тот же пул (salt = poolId),
// у Volatile — `allocate` с прежним salt. Индексы этого не различают: путь The Graph собирает историю
// по salt и ставит одно `open` от ПЕРВОГО открытия, индекс Envelop отдаёт одну строку на salt, где
// `entry` — сумма вложений всех открытий, а `lifetimeFees` — комиссии за все. События закрытия нет ни
// в одном.
//
// Граница текущего открытия известна точно и без индекса: это `openedAt` живой позиции. Контракт
// ставит его только при открытии с нуля; доливка, `recenter` и перенос в живой salt его сохраняют.
// Значит всё, что случилось раньше `openedAt`, относится к прошлым открытиям.

export type HistoryLives = {
  /** Текущее открытие: события с `openedAt` и позже, его комиссии, его `entry`, если он известен. */
  current: PositionHistory;
  /**
   * Прошлые открытия того же salt одной записью, или `undefined`, если их не было (или их нельзя
   * отличить — см. {@link splitLives}). Комиссии в ней реальны и входят в «заработано», но ни
   * процента, ни IL по ней не посчитать: момент закрытия нигде не записан.
   */
  earlier?: PositionHistory;
};

/**
 * Делит историю salt на текущее открытие и всё, что было до него.
 *
 * `openedAtSec` — `openedAt` живой позиции (unix-секунды, как отдаёт линза).
 *
 * Чего функция НЕ делает:
 *  · не делит события без `time`. Индекс Envelop на сетях без `chain_time` отдаёт события без
 *    времени — такие остаются в текущем открытии, как и до этой задачи;
 *  · не восстанавливает `entry` текущего открытия. Индекс отдаёт одно `entry` на salt, и после
 *    переоткрытия в нём сложены вложения всех открытий. Такое `entry` отбрасывается: IL и процент
 *    годовых от него были бы неверны, а «не знаем» здесь честнее. Скан из браузера читает только
 *    окно текущего открытия, поэтому до него эта ветка не доходит вовсе.
 */
export function splitLives(history: PositionHistory, openedAtSec: number): HistoryLives {
  if (!(openedAtSec > 0)) return { current: history };
  const isEarlier = (e: HistoryEvent) => e.time !== undefined && e.time < openedAtSec;
  if (!history.events.some(isEarlier)) return { current: history };

  const before = history.events.filter(isEarlier);
  const after = history.events.filter((e) => !isEarlier(e));

  const sum = (events: readonly HistoryEvent[], k: "fees0" | "fees1") =>
    events.reduce((s, e) => (e.kind === "fees" ? s + (e[k] ?? 0n) : s), 0n);
  const cur0 = sum(after, "fees0");
  const cur1 = sum(after, "fees1");

  const { entry: _allLives, ...rest } = history;
  const current: PositionHistory = {
    ...rest,
    // Индекс ставит `open` по первому открытию — у текущего своего маркера нет, ставим его сами.
    events: after.some((e) => e.kind === "open") ? after : [{ kind: "open", time: openedAtSec }, ...after],
    lifetimeFees0: cur0,
    lifetimeFees1: cur1,
    openedAt: openedAtSec,
  };
  // Прошлые открытия получают остаток от итога индекса, а не сумму своих событий: так две части
  // всегда складываются обратно в то, что сказал индекс, даже если какое-то событие пришло без сумм.
  const earlier: PositionHistory = {
    ...rest,
    events: before,
    lifetimeFees0: history.lifetimeFees0 > cur0 ? history.lifetimeFees0 - cur0 : 0n,
    lifetimeFees1: history.lifetimeFees1 > cur1 ? history.lifetimeFees1 - cur1 : 0n,
  };
  return { current, earlier };
}
