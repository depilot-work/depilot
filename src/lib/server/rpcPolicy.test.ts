import { describe, expect, it } from "vitest";
import {
  ALLOWED_METHODS,
  MAX_BATCH,
  MAX_BODY_BYTES,
  checkRpcBody,
  jsonRpcError,
} from "@/lib/server/rpcPolicy";

// Этот файл проверяет границу, а не удобство. Каждый тест соответствует одному способу использовать
// прокси не по назначению — все они были возможны до task_046, и до него же ни один не оставлял следа.

const call = (method: string, id: unknown = 1) => JSON.stringify({ jsonrpc: "2.0", id, method, params: [] });

describe("checkRpcBody — аллоулист", () => {
  it("пропускает то, чем живёт приложение", () => {
    for (const m of ["eth_call", "eth_getLogs", "eth_chainId", "eth_getTransactionReceipt"]) {
      const r = checkRpcBody(call(m));
      expect(r.ok, m).toBe(true);
    }
  });

  it("отбивает `eth_sendRawTransaction` — иначе это вещание чужих транзакций нашей квотой и с нашего IP", () => {
    const r = checkRpcBody(call("eth_sendRawTransaction"));
    expect(r).toMatchObject({ ok: false, status: 403, code: -32601, reason: "denied:eth_sendRawTransaction" });
  });

  it("отбивает `debug_*` и `trace_*`: включены ли они у провайдера, выяснять на проде не нужно", () => {
    expect(checkRpcBody(call("debug_traceTransaction")).ok).toBe(false);
    expect(checkRpcBody(call("trace_block")).ok).toBe(false);
  });

  it("не пропускает `eth_accounts`: он появлялся только из-за mock-коннектора в E2E", () => {
    expect(ALLOWED_METHODS.has("eth_accounts")).toBe(false);
    expect(checkRpcBody(call("eth_accounts")).ok).toBe(false);
  });

  it("батч со смесью разрешённого и запрещённого отбивается целиком", () => {
    // Пропустить половину значило бы отвечать наполовину: у батча один ответ.
    const body = JSON.stringify([
      { jsonrpc: "2.0", id: 1, method: "eth_call" },
      { jsonrpc: "2.0", id: 2, method: "eth_sendRawTransaction" },
    ]);
    expect(checkRpcBody(body)).toMatchObject({ ok: false, status: 403 });
  });

  it("наблюдательный режим пропускает незнакомый метод и называет его", () => {
    // Первый деплой аллоулиста только логирует: вием выбирает методы в рантайме, и статический
    // список — гипотеза. Ошибка в нём ломает пользовательский путь, поэтому сначала смотрим.
    const r = checkRpcBody(call("eth_getProof"), { observe: true });
    expect(r).toMatchObject({ ok: true });
    expect(r.ok && r.unknown).toEqual(["eth_getProof"]);
  });

  it("наблюдательный режим НЕ пропускает опасное — дыру ради наблюдения открытой не держим", () => {
    for (const m of ["eth_sendRawTransaction", "debug_traceCall", "personal_unlockAccount", "txpool_content"]) {
      expect(checkRpcBody(call(m), { observe: true }), m).toMatchObject({ ok: false, status: 403 });
    }
  });

  it("подменённый аллоулист не отменяет запрет опасного", () => {
    const r = checkRpcBody(call("eth_sendRawTransaction"), { allowlist: new Set(["eth_sendRawTransaction"]) });
    expect(r).toMatchObject({ ok: false, reason: "denied:eth_sendRawTransaction" });
  });

  it("при включённом запрете `unknown` пуст: список наполняется только в наблюдении", () => {
    const r = checkRpcBody(call("eth_call"));
    expect(r.ok && r.unknown).toEqual([]);
  });
});

describe("checkRpcBody — границы", () => {
  it("отбивает тело больше 256 КБ (замер: максимум 5 640 Б)", () => {
    const fat = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: ["x".repeat(MAX_BODY_BYTES)] });
    expect(checkRpcBody(fat)).toMatchObject({ ok: false, status: 413, reason: "body" });
  });

  it("считает байты, а не символы: кириллица длиннее своей длины в JS", () => {
    // Наивный `text.length` дал бы обход на многобайтовых символах.
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: ["я".repeat(200_000)] });
    expect(body.length).toBeLessThan(MAX_BODY_BYTES);
    expect(Buffer.byteLength(body, "utf8")).toBeGreaterThan(MAX_BODY_BYTES);
    expect(checkRpcBody(body)).toMatchObject({ ok: false, status: 413, reason: "body" });
  });

  it("отбивает батч длиннее восьми (замер: максимум один)", () => {
    const body = JSON.stringify(Array.from({ length: MAX_BATCH + 1 }, (_, i) => ({ id: i, method: "eth_call" })));
    expect(checkRpcBody(body)).toMatchObject({ ok: false, status: 413, reason: "batch" });
  });

  it("батч ровно в восемь проходит: граница не должна отрезать разрешённое", () => {
    const body = JSON.stringify(Array.from({ length: MAX_BATCH }, (_, i) => ({ id: i, method: "eth_call" })));
    expect(checkRpcBody(body)).toMatchObject({ ok: true, batch: true });
  });

  it("пустой батч — некорректный запрос, а не пустой ответ", () => {
    expect(checkRpcBody("[]")).toMatchObject({ ok: false, reason: "empty-batch" });
  });

  it("НЕ ограничивает диапазон eth_getLogs: полный диапазон пробуется намеренно", () => {
    // `scanLogRange` с `tryFullRange` спрашивает весь диапазон первым, и 413 провайдера — сигнал
    // резать на куски. Ограничение здесь сломало бы историю позиции и список операторов.
    const wide = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "eth_getLogs",
      params: [{ fromBlock: "0x0", toBlock: "latest" }],
    });
    expect(checkRpcBody(wide).ok).toBe(true);
  });
});

describe("checkRpcBody — мусор на входе", () => {
  it("битый JSON — это ошибка разбора JSON-RPC, а не 500", () => {
    expect(checkRpcBody("{не json")).toMatchObject({ ok: false, status: 400, code: -32700, reason: "parse" });
  });

  it("объект без метода и не-объекты отбиваются как Invalid Request", () => {
    expect(checkRpcBody('{"jsonrpc":"2.0","id":1}')).toMatchObject({ ok: false, code: -32600 });
    expect(checkRpcBody("[1,2,3]")).toMatchObject({ ok: false, code: -32600 });
    expect(checkRpcBody("null")).toMatchObject({ ok: false, code: -32600 });
  });

  it("метод не-строка не проходит: `{method: {}}` не должен превращаться в undefined-ключ", () => {
    expect(checkRpcBody('{"method":{},"id":1}')).toMatchObject({ ok: false, code: -32600 });
  });
});

describe("jsonRpcError", () => {
  it("отдаёт форму JSON-RPC, чтобы вием показал отказ RPC, а не сломанный ответ", () => {
    expect(JSON.parse(jsonRpcError(-32601, "Method not allowed: eth_sendRawTransaction", 7))).toEqual({
      jsonrpc: "2.0",
      id: 7,
      error: { code: -32601, message: "Method not allowed: eth_sendRawTransaction" },
    });
  });

  it("без id отдаёт null — спецификация требует эха, а вием сопоставляет ответы по нему", () => {
    expect(JSON.parse(jsonRpcError(-32700, "Parse error"))).toMatchObject({ id: null });
  });
});
