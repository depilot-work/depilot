# task_129 — Локальный MCP: чтения отказывали без операторского кошелька

**Статус:** done (2026-09-25) · **Ветка:** `task/129-reads-without-wallet` · **Severity:** S3 (первый
опыт нового пользователя начинается с ошибки; деньги не задеты) · **Найдено:** проверка свежескачанного
`@envelop/mcp-lp@1.2.1` в чистом HOME

## Симптом

После `setup_from_manager_url` → `setup_write_config` сервер переходит в настроенный режим с 23
инструментами, но даже `get_pool_price`, `get_manager_config`, `list_positions`, `oracle_status`
отвечают `No operator wallet … Call generate_wallet`. Пользователь, который только что подключил свой
менеджер и спросил «что у меня там», получает ошибку.

## Корень

`server.ts` создавал `Runtime` только при наличии аккаунта (`resolveOperatorAccount`), и все
инструменты — чтения тоже — шли через `requireRuntime()`. Чтениям аккаунт не нужен: `Reader` работает на
`publicClient`; аккаунт требовался только чтобы построить `walletClient` в `makeClients`.

## Сделано

- `Runtime` создаётся всегда; `account`/`source` — `null`, пока кошелька нет. `makeClients` строит
  `walletClient` только при наличии аккаунта; `switchTo` (activate) заполняет его на лету во всех уже
  поднятых сетях.
- `server.ts`: чтения — `chainOf`, без кошелька; `propose_*` — `signingChainOf`, `execute_*` и
  `get_wallet` — `requireWallet()` с прежним `no_wallet`. `get_status` без кошелька показывает сети без
  баланса.
- `Writer`: страховка на случай будущего инструмента, забывшего проверку. `execute` проверяет подписанта
  **первым делом** — до `recordOp` и до пометки intent как отправленного (иначе id считался бы
  потраченным без транзакции); `simulate` берёт аккаунт вне `try`, чтобы `no_wallet` не превращался в
  «Something went wrong». Тест: без кошелька — `no_wallet`, `writeContract` не вызван, intent не помечен.
- Документация скила (`setup.md`, `errors.md`), CHANGELOG; пакет 1.3.0, скил 4.3.0.

## Проверено

Собранный `dist/server.mjs`, чистый HOME, конфиг без кошелька, живой Arbitrum (`0xCD30…477b`): четыре
чтения — ok; `propose_claim_fees`, `get_wallet`, `execute_claim_fees` — `no_wallet`; `generate_wallet
(activate)` в том же процессе → `propose_claim_fees` доходит до симуляции и честно получает
`NotAuthorized` (новый адрес не оператор). Полный CI-набор зелёный.
