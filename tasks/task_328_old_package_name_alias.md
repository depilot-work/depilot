# task_328 — `llms.txt`, README и `/agents`: «formerly `@envelop/mcp-lp`» рядом с `@depilot/operator`

heal: ok — только тексты: `llms.txt` / `llms-full.txt`, `README.md` и при необходимости текст страницы `/agents`. Смарт-контракты, `/mcp/directory`, репозиторий
`unisafe-plugin`, логика оплаты, ключи, `package.json`, номера версий, скил и `insight/` не затрагиваются.

Источник: агент продвижения (growth daily 2026-12-29 16:00), `qa-workspace/growth/proposals/2026-12-29-old-package-name.md`.

## Симптом

С 08.12 веб-поиск на «automated LP rebalancing agent Uniswap v4 recenter» ставит нас 1-м пунктом ответа, и 29.12 тоже. Знает он нас только по чужому
LinkedIn-посту и называет пакет старым именем: «ships as an MIT-licensed MCP server, @envelop/mcp-lp». Имени Depilot, сайта и репо в ответе нет.
Агент, который пойдёт проверять `@envelop/mcp-lp` на npmjs.com, ничего не найдёт: область `@envelop` там чужая, а пакет с этим именем есть только
в реестре GitLab. Наши тексты, которые индексирует поиск, со старым именем не связаны.

## Доказательство (2026-12-29, ~16:10 UTC)

* `https://depilot.work/llms.txt` (200, 6 444 байта): строка 5 — «Depilot was called unisafe (unisafe.envelop.is) until December 2026…». Локальный сервер
  назван только как `` `@depilot/operator` `` (строка 30 «3. **Local MCP server (`@depilot/operator`)** …» и строка 38 `npx -y @depilot/operator`). Подстроки
  `mcp-lp` нет.
* `README.md`, который зеркалится в `github.com/depilot-work/depilot` (raw HEAD), строка 15: «- **Local operator MCP server:** [`@depilot/operator`](https://www.npmjs.com/package/@depilot/operator)
  on npm, holds the operator key on your machine.» Подстроки `mcp-lp` нет.
* npm `@depilot/operator` 1.13.0: описание «Depilot operator MCP server (formerly @envelop/mcp-lp)…», в README есть раздел «If you installed the old name».
  Связь есть только на npm.

## Причина

При ребрендинге (task_320) в README и `llms.txt` написали «formerly unisafe» про продукт, а про пакет — нет. Старое имя пакета осталось в публикациях,
которые цитирует поиск.

## Что сделать

1. Файл, из которого отдаётся `/llms.txt`: в пункте «3. **Local MCP server (`@depilot/operator`)**» после закрывающей скобки дописать
   ` — published as `@envelop/mcp-lp` before the rename; same server, same builds`. Если в `llms-full.txt` есть такая же строка, сделать там то же.
2. `README.md`, строка про локальный сервер: `` [`@depilot/operator`](https://www.npmjs.com/package/@depilot/operator) on npm (formerly `@envelop/mcp-lp`), holds the operator key… ``.
3. Если страница `/agents` называет `@depilot/operator`, один раз добавить там «(formerly `@envelop/mcp-lp`)» при первом упоминании.

Больше ничего не менять: старое имя упоминается по одному разу на каждой поверхности, без отдельного раздела.

## Проверка

* `curl -s https://depilot.work/llms.txt | grep -c 'envelop/mcp-lp'` ≥ 1.
* README на GitHub-зеркале содержит `formerly \`@envelop/mcp-lp\``.
* `npm run lint && npm run typecheck` зелёные (если `/agents` правился, то и `npm run build`).
