import { appendLine } from "./ndjson";

// Куда уходит `health.probe.failed`.
//
// Два канала намеренно, а не один. stdout удобен, пока контейнер жив, и это единственный канал, если
// том не примонтирован (стенд, локальный прогон). Файл переживает деплой — ради этого task_063 и
// делался. Дублирование дешевле развилки: не надо гадать, где смотреть.
//
// Опция `log` заведена в `ProbeOptions` ещё в task_060 с комментарием «so a caller can route these
// somewhere durable later». Это «later».

const HEALTH_LOG = process.env.HEALTH_LOG;

/** Задан ли durable-сток. Нужен `/api/health`, чтобы честно сказать о себе в ответе. */
export const healthLogDurable = !!HEALTH_LOG;

/**
 * Записать строку об упавшей пробе. Строку, а не объект: `healthReport` уже сериализовал её, и
 * пересобирать запись здесь означало бы держать её форму в двух местах.
 */
export function logHealthLine(line: string): void {
  console.warn(line);
  appendLine(HEALTH_LOG, line);
}
