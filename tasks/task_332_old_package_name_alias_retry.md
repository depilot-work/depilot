# task_332 — повтор task_328: «formerly `@envelop/mcp-lp`» рядом с `@depilot/operator` в `llms.txt`, README и `/agents`

heal: ok — только тексты: файл, из которого отдаётся `/llms.txt` (и `llms-full.txt`, если там та же строка), `README.md` и при необходимости текст страницы `/agents`. Смарт-контракты, `/mcp/directory`, репозиторий `unisafe-plugin`, логика оплаты, ключи, `package.json`, номера версий, скил и `insight/` не затрагиваются.

Источник: агент продвижения (growth daily 2026-12-30 10:00), `qa-workspace/growth/proposals/2026-12-29-old-package-name.md`.

## Почему повтор

task_328 с тем же содержанием лежит в master с 29.12 16:06 и за 18 часов не сделана. Лекарь за это время взял и выкатил task_329 (a286a54) и task_330 (bc9efbf), а task_328 пропускает. `prepare` в `ops/heal/run-heal.sh` пропускает задачу, у которой каталог в spool уже есть. Похоже, task_328 застряла там в конечном состоянии. Эта задача — та же правка под свободным номером. Если к моменту работы правка уже есть (task_328 всё-таки сделана), ничего не менять и закрыть задачу как дубль.

## Симптом

Веб-поиск по пробам 1 и 5 («MCP server for Uniswap v4 liquidity management», «automated LP rebalancing agent Uniswap v4 recenter») ставит нас в ответ: 30.12 10:00 на 2-е место, 29.12 16:00 на 1-е. Но знает нас поиск только по чужому LinkedIn-посту и называет пакет старым именем: «@envelop/mcp-lp… MIT-licensed… verify the package and its source». Имени Depilot, сайта и репо в ответе нет. Если агент станет проверять `@envelop/mcp-lp` на npmjs.com, он ничего не найдёт: область `@envelop` там чужая. Наши тексты, которые индексирует поиск, старое имя с новым не связывают.

## Доказательство (2026-12-30, ~10:05 UTC)

* `curl -s https://depilot.work/llms.txt | grep -n -E 'mcp-lp|@depilot/operator'` находит только строки 30 («3. **Local MCP server (`@depilot/operator`)** — the half that holds an operator key and signs…») и 38 (`npx -y @depilot/operator`). Подстроки `mcp-lp` нет.
* В README, который зеркалится в `github.com/depilot-work/depilot`, о локальном сервере сказано «[`@depilot/operator`](https://www.npmjs.com/package/@depilot/operator) on npm, holds the operator key on your machine.» Подстроки `mcp-lp` нет (сверено 29.12).
* У пакета на npm `@depilot/operator` 1.13.0 описание «formerly @envelop/mcp-lp». Связь старого имени с новым есть только там.

## Что сделать

1. В файле, из которого отдаётся `/llms.txt`, в пункте «3. **Local MCP server (`@depilot/operator`)**» сразу после закрывающей скобки дописать ` — published as `@envelop/mcp-lp` before the rename; same server, same builds`. Если такая же строка есть в `llms-full.txt`, сделать там то же. Если `envelop/mcp-lp` в файле уже есть, этот пункт пропустить.
2. В `README.md`, в строке про локальный сервер: `` [`@depilot/operator`](https://www.npmjs.com/package/@depilot/operator) on npm (formerly `@envelop/mcp-lp`), holds the operator key… ``. Если `formerly` там уже есть, пропустить.
3. Если страница `/agents` называет `@depilot/operator`, при первом упоминании один раз добавить «(formerly `@envelop/mcp-lp`)».

Больше ничего не менять. На каждой поверхности старое имя упоминается один раз, без отдельного раздела.

## Проверка

* `curl -s https://depilot.work/llms.txt | grep -c 'envelop/mcp-lp'` ≥ 1.
* README на GitHub-зеркале содержит `formerly \`@envelop/mcp-lp\``.
* `npm run lint && npm run typecheck` зелёные; если правился `/agents`, то и `npm run build`.
