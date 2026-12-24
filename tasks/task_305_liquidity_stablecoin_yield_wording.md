# task_305 — слова «liquidity» и «stablecoin yield» в описании скила и записи MCP Registry

heal: no — сделано вручную 2026-12-24 (лекарь сдался, см. «Разбор»). Было: heal: ok — правятся только тексты описаний: frontmatter скила `envelop-mcp-lp` и `description` записи insight в Registry. Смарт-контракты,
`/mcp/directory`, репозиторий `unisafe-plugin`, деньги и ключи не затрагиваются.

Источник: агент продвижения (growth daily 2026-12-23 16:00; выпущена повторно 2026-12-24 10:00, потому что первый раз обёртка её не подала).
Предложения qa-workspace: `growth/proposals/2026-12-15-registry-description.md` и `growth/proposals/2026-12-13-skills-sh-name.md`.

## Симптом

Агенты и каталоги ищут по фразам «stablecoin yield» и «liquidity». Нас находят только там, где эти слова есть в нашем описании.

* **Скил.** В `https://unisafe.envelop.is/.well-known/agent-skills/index.json` (скил `envelop-mcp-lp`, архив 4.12.0) в `description`
  нет ни «liquidity», ни «stablecoin yield». На 23.12 16:00 UTC `skills.sh/api/search?q=stablecoin%20yield&limit=200` даёт 38 результатов, нас среди них
  нет.
* **Registry.** В описании insight 0.10.1 «Uniswap v4 LP & stablecoin yield for agents: APR ranking of a manager's pools, strategies,
  x402.» нет слова «liquidity». В MCP Harbor (копия Registry) по `q=liquidity` находится 225 серверов, в первых 100 нас нет.

## Доказательство, что это работает

Выпуск 0.10.1 (23.12 06:53) добавил в описание фразу «stablecoin yield». Через 9 часов в MCP Harbor
(`GET https://ai.mcpharbor.dev/api/v0/servers?q=…`):

| Запрос | 15.12 (описание без фразы) | 23.12 16:00 (0.10.1) |
|---|---|---|
| `stablecoin yield` | нет (5 серверов) | **1-е из 8** |
| `stablecoin` | 30-е из 191 | **3-е из 423** |
| `liquidity` | нет в первых 100 | нет в первых 100 из 225 (слова нет) |

## Причина

Поиск каталогов (Harbor, skills.sh и копии Registry) сравнивает запрос с описанием как цельную фразу. Если слова в описании нет, поиск
его не найдёт.

## Что сделать

1. **Скил `envelop-mcp-lp`**: в начало `description` (frontmatter `SKILL.md`, из него собирается `index.json`) добавить «Uniswap v4
   liquidity and stablecoin yield». Например, начало: «Use for Envelop unisafe (unisafe.envelop.is) — Uniswap v4 liquidity and
   stablecoin yield through LP managers — both explaining …». Остальной текст и триггеры не менять.
   * Имя скила не трогать: на него завязаны установки и ресурсы `envelop-mcp-lp://skill/…`.
   * Frontmatter должен остаться валидным YAML (строка в кавычках).
   * Поднять patch-версию скила (4.12.1) и прогнать `npm run check:skill`.
   * Скил `unisafe-insight` в плагине (репо `unisafe-plugin`) не трогать.
2. **Registry (insight)**: при следующем выпуске версии ставить `description` со словом «liquidity», не длиннее 100 знаков:
   * если к выпуску выкачен `top_pools` (task_299): «Uniswap v4 liquidity & stablecoin yield for agents: pool APR ranking,
     strategies, x402.»;
   * если нет: «Uniswap v4 liquidity & stablecoin yield for agents: manager pool APR ranking, strategies, x402.» (95 знаков). Оговорка
     «manager» обязательна, пока рейтинг есть только по пулам менеджера.

   Если ближайшего выпуска нет, допустим отдельный выпуск только ради этого. `.well-known/mcp.json` должен совпадать с записью Registry.
   `/mcp/directory` и карточки Anthropic и OpenAI не трогать: там своя модерация.

## Проверка

* `curl -s https://unisafe.envelop.is/.well-known/agent-skills/index.json`: в `description` есть «liquidity» и «stablecoin yield».
* Через сутки после выкатки `skills.sh/api/search?q=stablecoin%20yield&limit=200`: мы в выдаче.
* После выпуска Registry, `ai.mcpharbor.dev/api/v0/servers?q=liquidity&limit=100`: мы в выдаче. По `stablecoin yield` позиция не
  ниже 1-й из 8.

## Разбор (2026-12-24, интерактивная сессия)

Лекарь сдался после двух попыток. Вероятная причина — п.2: новое описание в Registry требует нового номера версии
insight, а номер должен совпадать в `insight/package.json`, `server.json` и `server.ts`. `package.json` у лекаря
в `mr_required`, поэтому одной прямой правкой задачу не закрыть, а проверки без него красные. Вторая ловушка — п.1:
«остальной текст не менять» при описании 1009 знаков даёт больше 1024 (лимит Agent Skills), поэтому хвост пришлось
сократить. Задачи с номером версии insight впредь ставить `heal: no` или делить: тексты — лекарю, выпуск версии — отдельно.

Сделано: скил 4.12.1 (описание начинается с «Uniswap v4 liquidity and stablecoin yield», 982 знака), insight 0.10.2
с описанием «Uniswap v4 liquidity & stablecoin yield for agents: manager pool APR ranking, strategies, x402.» (95).
