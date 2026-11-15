import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// `HEALTH_LOG` читается на импорте модуля, поэтому окружение выставляется до динамического импорта,
// а модульный кэш сбрасывается между тестами. Иначе первый тест решал бы за остальные.

const settle = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => vi.resetModules());
afterEach(() => {
  delete process.env.HEALTH_LOG;
  vi.restoreAllMocks();
});

describe("logHealthLine", () => {
  it("пишет в оба канала: stdout переживает отсутствие тома, файл — деплой", async () => {
    const f = join(mkdtempSync(join(tmpdir(), "hl-")), "health.ndjson");
    process.env.HEALTH_LOG = f;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { logHealthLine, healthLogDurable } = await import("@/lib/server/healthLog");
    expect(healthLogDurable).toBe(true);

    const line = JSON.stringify({ evt: "health.probe.failed", name: "subgraph:130" });
    logHealthLine(line);

    expect(warn).toHaveBeenCalledWith(line);
    await vi.waitFor(() => expect(readFileSync(f, "utf8")).toBe(line + "\n"), { timeout: 2000, interval: 10 });
  });

  it("без переменной окружения остаётся ровно прежнее поведение — stdout и ничего больше", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { logHealthLine, healthLogDurable } = await import("@/lib/server/healthLog");

    expect(healthLogDurable).toBe(false);
    expect(() => logHealthLine("x")).not.toThrow();
    expect(warn).toHaveBeenCalledWith("x");
    await settle();
  });

  it("пишет строку как есть: форма записи принадлежит healthReport, а не стоку", async () => {
    // Пересобери мы её здесь — форма записи жила бы в двух местах и разъехалась бы, как разъехалась
    // конвертация bigint в task_074.
    const f = join(mkdtempSync(join(tmpdir(), "hl-")), "health.ndjson");
    process.env.HEALTH_LOG = f;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { logHealthLine } = await import("@/lib/server/healthLog");

    logHealthLine('{"evt":"health.probe.failed","detail":"строка с \\"кавычками\\""}');
    await vi.waitFor(
      () => {
        const rec = JSON.parse(readFileSync(f, "utf8").trim());
        expect(rec.detail).toBe('строка с "кавычками"');
      },
      { timeout: 2000, interval: 10 },
    );
  });
});
