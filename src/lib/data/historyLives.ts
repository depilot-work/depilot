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
 *  · без `lives` от индекса не восстанавливает `entry` текущего открытия: одно `entry` на salt после
 *    переоткрытия — это сумма вложений всех открытий, и оно отбрасывается (IL и процент от него были
 *    бы неверны). С `lives` (индекс Envelop, task_188) `entry` берётся у текущего открытия. Скан из
 *    браузера читает только окно текущего открытия, поэтому до него эта ветка не доходит вовсе.
 */
export function splitLives(history: PositionHistory, openedAtSec: number): HistoryLives {
  if (!(openedAtSec > 0)) return { current: history };
  const isEarlier = (e: HistoryEvent) => e.time !== undefined && e.time < openedAtSec;
  const before = history.events.filter(isEarlier);
  const after = history.events.filter((e) => !isEarlier(e));

  // Preferred: the index cut the salt itself (apiservice task 012, task_188). Its last opening is the
  // live one when it is still open; it carries that opening's own fees and its own entry, and needs
  // no block times — so it also works where the index has none (130, 8453).
  const lives = history.lives;
  const last = lives?.[lives.length - 1];
  if (lives && last && !last.closed) {
    if (lives.length === 1) return { current: history };
    return assemble(history, openedAtSec, before, after, [last.lifetimeFees0, last.lifetimeFees1], last.entry);
  }

  // Fallback: no cut from the index (other sources, or it is behind the chain). Cut by time.
  if (before.length === 0) return { current: history };
  const sum = (k: "fees0" | "fees1") => after.reduce((s, e) => (e.kind === "fees" ? s + (e[k] ?? 0n) : s), 0n);
  return assemble(history, openedAtSec, before, after, [sum("fees0"), sum("fees1")], undefined);
}

function assemble(
  history: PositionHistory,
  openedAtSec: number,
  before: HistoryEvent[],
  after: HistoryEvent[],
  [cur0, cur1]: [bigint, bigint],
  entry: PositionHistory["entry"],
): HistoryLives {
  const { entry: _allLives, lives: _cut, ...rest } = history;
  const current: PositionHistory = {
    ...rest,
    // Index `open` markers are per salt, not per opening — the current one gets its own.
    events: after.some((e) => e.kind === "open") ? after : [{ kind: "open", time: openedAtSec }, ...after],
    ...(entry ? { entry } : {}),
    lifetimeFees0: cur0,
    lifetimeFees1: cur1,
    openedAt: openedAtSec,
  };
  // Earlier openings get the remainder of the index's total, so the two always add up to it.
  const earlier: PositionHistory = {
    ...rest,
    events: before,
    lifetimeFees0: history.lifetimeFees0 > cur0 ? history.lifetimeFees0 - cur0 : 0n,
    lifetimeFees1: history.lifetimeFees1 > cur1 ? history.lifetimeFees1 - cur1 : 0n,
  };
  return { current, earlier };
}
