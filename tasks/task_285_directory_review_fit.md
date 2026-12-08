# task_285 — /mcp/directory и каталожный плагин под ревью каталога Anthropic

Статус: сделано 2026-12-08, master.

## Симптом
Подача в claude.ai/directory остановилась на двух вещах (отчёт браузерной сессии владельца):
- коннектор: часть acknowledgements на шаге Compliance нельзя было честно отметить. На `/mcp/directory`
  было 21 инструмент, из них платные executor/watch/relayer; описания ссылались на другие инструменты
  («use quote_create_manager → create_manager», «propose_move», «next: get_strategy»), содержали указания модели
  и нелатинский текст («Сторож»); server instructions велели читать SKILL.md до ответа; ни у одного инструмента
  не было `annotations.title`;
- плагин `dao-envelop/unisafe-plugin` (fc81d08): 3 блокирующие ошибки Validate — локальный stdio-сервер
  (только для Verified-организаций), `--@envelop:registry` в npx (код может поменяться после ревью),
  поле `network` в plugin.json.
Плюс при сверке нашлось: `/privacy` обещала «No IP addresses», а `logInitialize` писал `cf-connecting-ip`.

## Что сделано (полный `/mcp` и основной плагин не тронуты)
- `insight/agent/directory.ts`: белый список `DIRECTORY_TOOLS` (12 инструментов из 21; ушли
  executor_prepare/status/terms, get_operation, relayer_status, все watch_*); для каждого свой нейтральный
  title/description (`DIRECTORY_FACES`), `annotations.title`; ответы на этом эндпоинте теряют пункты `next`,
  ведущие к инструментам вне листинга, к платным и локальным сервисам (по предложениям).
- `insight/skill.ts`: отдельные instructions для `/mcp/directory` — описание и границы, без SKILL.md и без
  чужих инструментов. Ресурсы скила по-прежнему отдаются.
- `insight/server.ts`: IP убран из строки `mcp initialize`.
- `/privacy`: hosted MCP — оба эндпоинта, диагностическая строка без IP; access-лог traefik с IP, 14 дней;
  rate-limit по IP в памяти; «не для лиц младше 18»; дата 2026-12-08.
- `/agents`: раздел `#directory` — что это, чем отличается от `/mcp`, 12 инструментов по строке.
- `mcp/plugin-directory/`: отдельный исходник каталожного плагина `unisafe-insight` (только http
  `/mcp/directory`, без `network`, свой скил `unisafe-insight`). `scripts/plugin-github-sync.sh` и джоба
  `plugin-github` теперь публикуют его. `mcp/plugin` (маркетплейс, `npx skills add`, zip) прежний.

## Проверка
`insight/agent/directory.test.ts`: список = DIRECTORY_TOOLS, у всех readOnlyHint и title; ни в описаниях,
ни в аргументах, ни в instructions нет имён инструментов вне листинга, x402/pay/paid/Free./subscribe,
«do not/always/you must/before answering/next:», нелатинских букв и невидимых символов; `next` чистится
только на directory; страница /agents перечисляет ровно эти инструменты; плагин — только http.
`claude plugin validate mcp/plugin-directory` — чисто.

## Дополнение 2026-12-08: 9 инструментов
По решению владельца (вариант А) из `/mcp/directory` убраны rank_pools, suggest_move, get_prices: их APR и цены
берутся из `entry-gateway.backend-prod.api.uniswap.org/data.v2` (и сабграфа Uniswap v4), а не из наших
источников. Остальные 9 отвечают только из нашего индекса/history API, on-chain через наши RPC и Think Tank —
в портале можно честно отвечать «We own the API». Полный `/mcp` не меняется (29 инструментов).

## Дополнение 2026-12-08: 5 инструментов, без транзакций
Каталог Anthropic автоматически отклонил коннектор: «Builds crypto transactions the user signs» — запрещены и
неподписанные транзакции, и запросы подписи. Решение владельца: каталожная редакция только читает данные.
С `/mcp/directory` убраны prepare_create_manager/deposit/withdraw/set_operator (остались list_managers,
list_operators, get_position_history, list_strategies, get_strategy) и MCP-ресурсы скила (полный скил описывает
prepare_*, операторские действия и платные сервисы; отдельной каталожной копии ресурсов не делали — меньшее
изменение). Instructions — read-only, «builds no transactions». `next` на этом эндпоинте теряет подсказки про
подпись, неподписанные транзакции и prepare_*. Скил, README и описание плагина unisafe-insight — без транзакций,
изменения в менеджере — в приложении. Полный `/mcp` (29 инструментов, 8 ресурсов) не меняется.

## Открыто
Источник APR/цен — `entry-gateway.backend-prod.api.uniswap.org/data.v2` (внутренний бэкенд интерфейса Uniswap
Labs, разрешения нет). В портале — отвечать «third-party APIs»; перевод `/mcp/directory` на свой индекс и
цепь — отдельной задачей по решению владельца.
