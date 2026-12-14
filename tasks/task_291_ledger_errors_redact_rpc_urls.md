# task_291 — Ledger: не отдавать URL RPC с ключом в ошибках `/v2/managers/…/ledger`, `get_manager_ledger` и Next-прокси

Находка: `qa-workspace/quality/findings/2026-12-14-ledger-error-leaks-rpc-key.md` (S3).

## Симптом

При отказе основного и резервного RPC сети страница менеджера получает от `/api/managers/<chain>/<manager>/ledger`
`{"status":"unavailable","error":"HTTP request failed. … URL: https://<провайдер>/<ключ> …"}`. Ту же строку получает агент из
`get_manager_ledger` на публичном `/mcp`. Ключ провайдера лежит в пути URL.

## Доказательство (код `origin/master` `150d27e`)

* `insight/ledger/service.ts:47` — `const head = await (client as LedgerClient).getBlockNumber();` вне try/catch.
* `insight/server.ts:414-420` — маршрут ledger ловит только `LedgerUnavailable`, остальное `throw`.
* `insight/server.ts:541` — общий обработчик: `send(res, 500, { error: err.message })`, без редакции.
* `src/app/api/managers/[chainId]/[manager]/ledger/route.ts` — при `!res.ok` отдаёт `body.error` браузеру как есть; в
  `catch` — `e.message`.
* `insight/server.ts:252` — `get_manager_ledger` без обёртки: SDK MCP вернёт `err.message` текстом ошибки инструмента.
* viem: `HttpRequestError` пишет `URL: ${getUrl(url)}`, а `getUrl` чистит только basic-auth
  (`node_modules/viem/errors/utils.ts:30-40`).
* Для `lastError` сканера редакция уже есть (`scanner.ts:178`, `redactUrls` из `mcp/json.ts:26`), для `answer` — нет.

## Что делать

1. `insight/ledger/service.ts`: обернуть `getBlockNumber()` (и любой другой сетевой вызов вне `try` в `answer`) →
   `throw new LedgerUnavailable(redactUrls(String(err.shortMessage ?? err.message)).slice(0, 160))`. Маршрут уже
   превращает `LedgerUnavailable` в ответ без утечки. Если для «RPC недоступен» нужен не 404, а 503, завести отдельный класс
   и отдавать 503.
2. `insight/server.ts:541`: `error: redactUrls(message)`. Это общий выход, им пользуются все REST-маршруты.
3. `get_manager_ledger` (и, по-хорошему, общий обработчик ошибок инструментов `/mcp`): текст ошибки через `redactUrls`.
4. `src/app/api/managers/[chainId]/[manager]/ledger/route.ts`: не пробрасывать `body.error`/`e.message` браузеру как есть.
   Достаточно `reason: "unavailable"` или того же `redactUrls`.

## Тесты (дописать)

* `insight/ledger/*.test.ts`: клиент, чей `getBlockNumber` бросает ошибку с текстом `URL: https://rpc.example/SECRETKEY`;
  `answer()` бросает `LedgerUnavailable`, в тексте `rpc.example`, нет `SECRETKEY`.
* Тест маршрута Next: upstream отвечает 500 с `error`, содержащим `https://rpc.example/SECRETKEY`; в ответе нет
  `SECRETKEY`.

## Как проверить

Тесты выше зелёные, `npm run lint && npm run typecheck && npm run coverage` зелёные. После выката
`grep -c "URL: https" ` по ответам ledger в логах/тестовом прогоне — 0.
