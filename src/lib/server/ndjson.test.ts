import { describe, expect, it, vi, afterEach } from "vitest";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendLine, appendRecord } from "@/lib/server/ndjson";

// Сток проверяется на три свойства, и все три — про то, чтобы он не навредил: не писать, когда не
// просили; не ронять запрос, когда диск против; дописывать, а не перезаписывать.

const dir = () => mkdtempSync(join(tmpdir(), "ndjson-"));
const settle = () => new Promise((r) => setTimeout(r, 20));

afterEach(() => vi.restoreAllMocks());

describe("appendLine", () => {
  it("молчит, когда путь не задан: сток выключен, а не сломан", async () => {
    expect(() => appendLine(undefined, "x")).not.toThrow();
    expect(() => appendLine("", "x")).not.toThrow();
    await settle();
  });

  it("дописывает, а не перезаписывает — иначе сток хранил бы последнюю строку", async () => {
    const f = join(dir(), "a.ndjson");
    appendLine(f, "первая");
    await settle();
    appendLine(f, "вторая");
    await vi.waitFor(() => expect(readFileSync(f, "utf8")).toBe("первая\nвторая\n"), { timeout: 2000, interval: 10 });
  });

  it("не бросает и не отклоняет промис, когда записать нельзя", async () => {
    // Каталога нет — запись обязана провалиться. Диагностика, роняющая обслуживаемый запрос, хуже
    // отсутствующей: тот же контракт, что у rpcMetrics.
    const f = join(dir(), "нет-такого-каталога", "b.ndjson");
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    expect(() => appendLine(f, "x")).not.toThrow();
    await settle();
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    expect(existsSync(f)).toBe(false);
  });
});

describe("appendRecord", () => {
  it("кладёт одну JSON-строку на запись: формат стока задан здесь, а не у вызывающих", async () => {
    const f = join(dir(), "c.ndjson");
    appendRecord(f, { evt: "health.probe.failed", name: "rpc:1", ms: 12 });
    await vi.waitFor(
      () => {
        const lines = readFileSync(f, "utf8").trim().split("\n");
        expect(lines).toHaveLength(1);
        expect(JSON.parse(lines[0])).toEqual({ evt: "health.probe.failed", name: "rpc:1", ms: 12 });
      },
      { timeout: 2000, interval: 10 },
    );
  });
});
