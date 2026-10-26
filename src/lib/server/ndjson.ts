import { appendFile } from "node:fs/promises";

// Один способ дописать строку в NDJSON-сток, общий для всех, кто пишет в `logs/`.
//
// Появился в task_063. До него durable-сток был ровно один — клиентские ошибки (task_058), — и
// когда task_060 добавил `health.probe.failed`, тот ушёл в `console.warn`, то есть в stdout
// контейнера. Контейнер живёт до ближайшего деплоя: 23 августа их было три подряд, и к вечеру от
// логов приложения осталось пять строк стартового баннера — починку task_074 пришлось доказывать по
// логу traefik, потому что своего у приложения не было. Предсказано находкой
// `2026-08-12-degraded-diagnostics-die-with-the-container` за одиннадцать дней до того, как сбылось.
//
// Контракт у записи один и тот же для обоих стоков, и он не про удобство:
//
//   * **не стоит запроса.** Fire-and-forget, ошибки проглатываются: диагностика, которая роняет
//     обслуживаемый запрос, хуже отсутствующей. Тот же контракт у `rpcMetrics.ts`;
//   * **выключена, пока не задан путь.** Без переменной окружения сток не существует — на стенде и
//     в тестах никто не пишет на диск случайно;
//   * **append-only, без открытия файла на удержание.** Это условие работы logrotate с
//     `copytruncate`: он усекает файл на месте, и писатель обязан не держать смещение.

/**
 * Дописать одну готовую строку. `file` — путь из окружения; `undefined` или пустая строка означают
 * «стока нет», и это не ошибка.
 */
export function appendLine(file: string | undefined, line: string): void {
  if (!file) return;
  // Chained per file (task_209): two `appendFile` calls in a row run in parallel on the thread pool,
  // and the later line could land first — the refusal journal came out with its burst summary before
  // the burst. Each write starts when the previous one to the same file has settled.
  const write = (tails.get(file) ?? Promise.resolve()).then(() => appendFile(file, line + "\n")).catch((err: unknown) => {
    // Swallowed, still — but not silently: the first failure per process and file is printed, or a
    // sink that cannot be written is indistinguishable from one nothing is written to (task_110).
    if (warned.has(file)) return;
    warned.add(file);
    console.warn(JSON.stringify({ evt: "sink.append.failed", t: Date.now(), file, reason: err instanceof Error ? err.message : String(err) }));
  });
  tails.set(file, write);
  void write.then(() => {
    if (tails.get(file) === write) tails.delete(file);
  });
}
const warned = new Set<string>();
const tails = new Map<string, Promise<void>>();

/** То же для объекта. Сериализация здесь, чтобы вызывающие не расходились в формате. */
export function appendRecord(file: string | undefined, record: unknown): void {
  appendLine(file, JSON.stringify(record));
}
