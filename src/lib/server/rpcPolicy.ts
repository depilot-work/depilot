// Политика прокси `/api/rpc/<chainId>`: что пропускать наверх, а что отбивать здесь.
//
// Прокси существует, чтобы URL провайдера с секретом не попал в браузерный бандл (см. `wagmi.ts`),
// и эту работу он делает. Проблема в другом: same-origin прокси без политики — это, с точки зрения
// любого, кто открыл вкладку «сеть», **публичный бесплатный RPC, оплаченный нашей квотой**, до
// которого доезжает один `curl`. Через него достижим `eth_sendRawTransaction`, то есть чужую
// подписанную транзакцию можно вещать нашими деньгами и с нашего IP; достижимы `debug_*`/`trace_*`,
// и узнавать, включены ли они у провайдера, экспериментально на проде — плохая идея.
//
// Модуль чистый и без сети намеренно: политику проверяют тесты, а не прод. Тот же приём, что в
// `chainRoute.ts` и `withdrawIdle.ts`, и он же кладёт файл под 85-процентный гейт покрытия.
//
// ЧЕГО ЗДЕСЬ НЕТ И ПОЧЕМУ. Проверки `Origin` нет: заголовок задаёт вызывающий, `curl` его просто не
// шлёт, и принимать его за границу — самообман. Ограничение диапазона `eth_getLogs` тоже не здесь:
// `scanLogRange` НАМЕРЕННО пробует полный диапазон первым, когда провайдер это умеет, и его 413 —
// штатный сигнал начать резать на куски. Ограничить диапазон здесь значило бы сломать историю
// позиции и список операторов в первый же день (замер: p50 9 999 блоков, но максимум 261 659).

/** Разобранный запрос: один объект или батч. */
export type RpcCall = { method: string; id?: unknown };

export type PolicyOk = {
  ok: true;
  calls: RpcCall[];
  batch: boolean;
  /** Методы вне аллоулиста, пропущенные наблюдательным режимом. Пусто, когда запрет включён. */
  unknown: string[];
};
export type PolicyError = {
  ok: false;
  /** HTTP-код ответа. */
  status: number;
  /** Код ошибки JSON-RPC — вием показывает её как отказ RPC, а не как сломанный ответ. */
  code: number;
  message: string;
  /** Короткая причина для лога. Без тела запроса: в нём адреса кошельков. */
  reason: string;
};
export type PolicyResult = PolicyOk | PolicyError;

/**
 * Разрешённые методы: объединение того, что реально наблюдалось в замере, и того, что вием может
 * позвать на пути записи и ожидания квитанции, но что в замере не сработало (за прогон никто не
 * подписывал транзакцию). Список выведен по исходникам виема, а не угадан.
 *
 * `eth_accounts` здесь НЕТ намеренно: он появлялся в замере только потому, что E2E-сборка использует
 * mock-коннектор виема, и запрос уходил в транспорт. В проде на него отвечает кошелёк, до прокси он
 * не доходит — а был при этом самым медленным из измеренного (p50 343 мс), потому что провайдер на
 * методы кошелькового пространства ответить не может.
 *
 * `eth_sendRawTransaction` здесь НЕТ и не должен появиться «заодно»: если продукту когда-нибудь
 * понадобится вещать транзакции самому, это отдельное решение с отдельным разбором.
 */
export const ALLOWED_METHODS: ReadonlySet<string> = new Set([
  "eth_chainId",
  "eth_blockNumber",
  "eth_call",
  "eth_getBalance",
  "eth_getCode",
  "eth_getLogs",
  "eth_getBlockByNumber",
  "eth_getBlockByHash",
  "eth_getTransactionByHash",
  "eth_getTransactionReceipt",
  "eth_getTransactionCount",
  "eth_estimateGas",
  "eth_gasPrice",
  "eth_maxPriorityFeePerGas",
  "eth_feeHistory",
  "net_version",
  "web3_clientVersion",
]);

/**
 * То, что запрещено всегда — включая наблюдательный режим.
 *
 * Аллоулист по задаче раскатывается в два шага: сначала прокси логирует незнакомый метод и всё равно
 * пропускает его наверх, потом список пополняется по журналу и включается запрет. Причина здравая —
 * вием выбирает методы в рантайме, и статический список это гипотеза; ошибка в нём ломает
 * пользовательский путь.
 *
 * Но держать ради этого открытой саму дыру не нужно. Опасное — вещание транзакций и отладочные
 * пространства — отбивается сразу, в обоих режимах: ни один из этих методов приложение не зовёт ни
 * на одном пути, так что ложным срабатыванием тут рисковать нечем, а ценой промедления — вполне.
 */
const ALWAYS_DENIED = [
  /^eth_sendRawTransaction$/,
  /^eth_sendTransaction$/,
  /^(debug|trace|admin|personal|miner|txpool|les|clique|istanbul)_/,
];

export const isAlwaysDenied = (method: string): boolean => ALWAYS_DENIED.some((re) => re.test(method));

/**
 * Потолок тела. Замер: максимум 5 640 Б, p95 4 872 — то есть 256 КБ великодушны примерно в 45 раз.
 * Смысл не в том, чтобы обрезать нормальный трафик, а в том, чтобы у чужого запроса был потолок.
 */
export const MAX_BODY_BYTES = 256 * 1024;

/**
 * Потолок батча. Замер: максимальный батч — **единица**, JSON-RPC-батчей не происходит вовсе, потому
 * что вием сводит чтения в один `eth_call` через Multicall3. Восемь — это граница худшего случая, а
 * не форма обычного трафика: батч это обычный массив, и один POST может нести тысячи вызовов.
 */
export const MAX_BATCH = 8;

const err = (status: number, code: number, message: string, reason: string): PolicyError => ({
  ok: false,
  status,
  code,
  message,
  reason,
});

/**
 * Проверить тело запроса. `bodyBytes` передаётся отдельно от разобранного текста, потому что
 * заголовок `content-length` задаёт вызывающий, а верить надо прочитанному.
 */
export function checkRpcBody(
  text: string,
  opts: { allowlist?: ReadonlySet<string>; observe?: boolean } = {},
): PolicyResult {
  const allow = opts.allowlist ?? ALLOWED_METHODS;

  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) {
    return err(413, -32600, "Request body too large", "body");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // -32700 Parse error — тот самый код, который вием покажет как отказ RPC, а не как 500.
    return err(400, -32700, "Parse error", "parse");
  }

  const batch = Array.isArray(parsed);
  const items: unknown[] = batch ? (parsed as unknown[]) : [parsed];

  if (batch && items.length === 0) {
    return err(400, -32600, "Invalid Request", "empty-batch");
  }
  if (items.length > MAX_BATCH) {
    return err(413, -32600, `Batch too large (${items.length} > ${MAX_BATCH})`, "batch");
  }

  const calls: RpcCall[] = [];
  const unknown: string[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) {
      return err(400, -32600, "Invalid Request", "shape");
    }
    const method = (item as { method?: unknown }).method;
    if (typeof method !== "string" || method.length === 0) {
      return err(400, -32600, "Invalid Request", "shape");
    }
    // Батч со смесью разрешённого и запрещённого отбивается ЦЕЛИКОМ. Пропустить половину значило бы
    // отвечать наполовину: у JSON-RPC батча один ответ, и частичный отказ пришлось бы выдумывать.
    if (isAlwaysDenied(method)) {
      return err(403, -32601, `Method not allowed: ${method}`, `denied:${method}`);
    }
    if (!allow.has(method)) {
      if (!opts.observe) {
        return err(403, -32601, `Method not allowed: ${method}`, `method:${method}`);
      }
      unknown.push(method);
    }
    calls.push({ method, id: (item as { id?: unknown }).id });
  }

  return { ok: true, calls, batch, unknown };
}

/**
 * Тело ошибки в форме JSON-RPC. Форма важна: вием разбирает ответ и показывает `error.message`
 * пользователю как отказ RPC. Отдай мы `{ "error": "..." }`, он сообщил бы о сломанном ответе, и в
 * консоли вместо «метод запрещён» была бы загадка.
 *
 * `id` берётся из запроса, когда он там был: спецификация требует эха, а вием сопоставляет ответы по
 * нему. Для батча отдаётся один объект — так же делают провайдеры, когда батч не разобрался.
 */
export function jsonRpcError(code: number, message: string, id: unknown = null): string {
  return JSON.stringify({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
}
