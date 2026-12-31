# task_333 — create_manager: пример quoteId для проверки каталогом (paidmcp)

heal: no (сделано вручную 2026-12-30)

## Симптом

PR в каталог paidmcp (github.com/paidmcp/directory/pull/135) не сливают: их автоматическая проверка
зовёт `create_manager` без котировки и получает ошибку ввода, а не запрос оплаты x402. Проверка
берёт аргументы из `examples` схемы инструмента, а у `quoteId` их нет. С живой котировкой всё
работает: они сами получили $0.10 на Base и Arbitrum на наш `payTo`.

## Причина

`create_manager(quoteId)` требует настоящую котировку от `quote_create_manager`: она живёт 120 с и
фиксирует владельца и calldata. Без неё платить не за что, поэтому 404/ошибка ввода.

## Сделано

- `insight/relayer/sample.ts`: `SAMPLE_QUOTE_ID = "q_000000000000000000000000"`. Настоящие id
  случайные, этот никогда не выдаётся.
- Схема `create_manager`: у `quoteId` `examples: [SAMPLE_QUOTE_ID]` (у `get_operation` нет).
- Релейер, `create(SAMPLE_QUOTE_ID)`:
  - без платежа — настоящий 402 на минимальную цену ($0.10) на настоящий `payTo`, с описанием
    «sample quote for directory checks»;
  - с платежом — тот же 402 `PaymentRequired`, причина отказа в `error` (как у невалидного
    платежа; так просит проверка paidmcp, 31.12). Платёж не проверяется и не списывается, транзакций нет.
    Это важно, потому что обычный путь списывает оплату до отправки транзакции.
- `op(SAMPLE_QUOTE_ID)` — `status: "sample"`.
- Тесты: `insight/relayer/service.test.ts` (402 / отказ платежа / ничего не списано и не
  отправлено), `insight/agent/relayer.test.ts` (example в схеме).
