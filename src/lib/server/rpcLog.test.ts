import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

// Ограничение частоты — единственное, ради чего этот файл существует отдельно, поэтому оно и
// проверяется. Строка пишется на каждый отказ, а отказы приходят пачкой ровно тогда, когда кто-то
// долбится в прокси: без потолка защита от исчерпания чужой квоты стала бы способом исчерпать свой диск.

const settle = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => vi.resetModules());
afterEach(() => {
  delete process.env.RPC_LOG;
  vi.restoreAllMocks();
});

describe("logRpcLine", () => {
  it("пропускает не чаще пяти строк в секунду и считает пропущенные", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { logRpcLine } = await import("@/lib/server/rpcLog");

    logRpcLine('{"evt":"rpc.rejected","reason":"rate"}', 1000);
    for (let i = 0; i < 50; i++) logRpcLine('{"evt":"rpc.rejected","reason":"rate"}', 1000 + i);
    expect(warn).toHaveBeenCalledTimes(1);

    // Следующая разрешённая строка НЕСЁТ число проглоченных: молча съеденный всплеск выглядит в
    // журнале как единичный случай — ровно та ошибка, которую контур ловит у себя весь август.
    logRpcLine('{"evt":"rpc.rejected","reason":"rate"}', 1300);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(JSON.parse(warn.mock.calls[1][0] as string)).toMatchObject({ dropped: 50 });
  });

  it("разные виды отказов не глушат друг друга: заливает журнал всегда один вид", async () => {
    // Общий потолок проверялся первым и сразу показал, чем плох: четыре разных отказа подряд
    // схлопывались в одну строку. Редкий и ценный отказ терять ради защиты от частого нельзя.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { logRpcLine } = await import("@/lib/server/rpcLog");
    logRpcLine('{"evt":"rpc.rejected","reason":"denied:eth_sendRawTransaction"}', 0);
    logRpcLine('{"evt":"rpc.rejected","reason":"parse"}', 1);
    logRpcLine('{"evt":"rpc.rejected","reason":"batch"}', 2);
    logRpcLine('{"evt":"rpc.rejected","reason":"rate"}', 3);
    expect(warn).toHaveBeenCalledTimes(4);
  });

  it("имя метода в хвосте не плодит ключей: вид отказа — это префикс до двоеточия", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { logRpcLine } = await import("@/lib/server/rpcLog");
    logRpcLine('{"reason":"method:eth_a"}', 0);
    logRpcLine('{"reason":"method:eth_b"}', 1);
    logRpcLine('{"reason":"method:eth_c"}', 2);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("после паузы счётчик пропущенных обнуляется", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { logRpcLine } = await import("@/lib/server/rpcLog");
    logRpcLine('{"a":1}', 0);
    logRpcLine('{"a":1}', 5_000);
    expect(JSON.parse(warn.mock.calls[1][0] as string).dropped).toBeUndefined();
  });

  it("без RPC_LOG пишет только в stdout и не падает", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { logRpcLine, rpcLogDurable } = await import("@/lib/server/rpcLog");
    expect(rpcLogDurable).toBe(false);
    expect(() => logRpcLine('{"a":1}', 0)).not.toThrow();
    expect(warn).toHaveBeenCalled();
    await settle();
  });

  it("с RPC_LOG дописывает в файл — запись переживает деплой", async () => {
    const { mkdtempSync, readFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const f = join(mkdtempSync(join(tmpdir(), "rpclog-")), "rpc.ndjson");
    process.env.RPC_LOG = f;
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const { logRpcLine } = await import("@/lib/server/rpcLog");
    logRpcLine('{"evt":"rpc.rejected","reason":"denied:eth_sendRawTransaction"}', 0);
    // Запись fire-and-forget и идёт на пуле потоков libuv: под нагрузкой CI фиксированной паузы не
    // хватало (task_267), поэтому ждём, пока строка появится. До создания файла readFileSync бросит
    // ENOENT, и waitFor повторит.
    await vi.waitFor(
      () => {
        expect(JSON.parse(readFileSync(f, "utf8").trim())).toMatchObject({
          evt: "rpc.rejected",
          reason: "denied:eth_sendRawTransaction",
        });
      },
      { timeout: 2000, interval: 10 },
    );
  });
});
