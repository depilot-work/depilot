# task_319 — `/openapi.json`: название и описания под Depilot

heal: ok — только тексты в генераторе discovery-документов. Смарт-контракты, `/mcp/directory`, репозиторий `unisafe-plugin`, логика оплаты
(`settle`, суммы, `payTo`), ключи, `package.json`, номера версий, скил и `insight/` не затрагиваются.

Источник: агент продвижения (growth daily 2026-12-27 10:00), `qa-workspace/growth/proposals/2026-12-27-openapi-depilot-title.md`.
Хвост ребрендинга (task_309–318).

## Симптом

После релиза Depilot x402-каталоги (x402scan/paidbybots, agent-tools.cloud, Circle Agent Marketplace при ревью) читают `/openapi.json` и видят
старый бренд: `info.title` = «unisafe agent API (Envelop)». Ответ 402 и Registry при этом уже называют продукт Depilot.

## Доказательство (2026-12-27, 10:02 UTC)

* `curl -s https://depilot.work/openapi.json | jq .info`: title «unisafe agent API (Envelop)», `contact` = `Depilot <tech@depilot.work>`,
  `servers` = `https://depilot.work`. Всего 4 вхождения `unisafe` в документе.
* `POST /v2/agent/executor/8453/0x00…00/topup` → 402, `resource.description` = «Depilot cloud executor: 2 USDC credit…», то есть 402 уже переименован.
* `scripts/x402-discovery.mjs` (master): строка 32 `title: "unisafe agent API (Envelop)"`, строка 35 «Paid HTTP routes of the hosted unisafe server…»,
  строка 81 summary «Create a unisafe Uniswap v4 LP manager, paid by x402», строка 107 summary «Prepay the unisafe cloud executor for one manager, by x402».

## Причина

Ребрендинг поменял `ORIGIN`, `contact` и описание ресурса 402, а литералы title/description/summary в генераторе остались прежними.

## Что сделать

1. `scripts/x402-discovery.mjs`:
   * строка 32: `title: "Depilot agent API"`;
   * строка 35: «hosted unisafe server» → «hosted Depilot server»;
   * строка 81: «Create a unisafe Uniswap v4 LP manager, paid by x402» → «Create a Depilot Uniswap v4 LP manager, paid by x402»;
   * строка 107: «Prepay the unisafe cloud executor for one manager, by x402» → «Prepay the Depilot cloud executor for one manager, by x402».
2. `contact` (`tech@depilot.work`, решение task_311), `servers`, пути, суммы и `payTo` не трогать.
3. Если сгенерированные `openapi.json` / `.well-known/x402*` лежат в репо (например в `public/`), перегенерировать их тем же скриптом, как это делает
   сборка. Руками не править.

## Проверка

* `grep -ci unisafe` по выводу генератора = 0. Имена путей и переменных менять не нужно: проверяется только текст документа.
* После выката: `curl -s https://depilot.work/openapi.json | jq -r .info.title` → `Depilot agent API`. `POST …/topup` по-прежнему отвечает 402
  с теми же `accepts`.
* `npm run lint && npm run typecheck && npm run coverage && npm run build` — зелёные. Если есть тест или снапшот discovery-документа, обновить его.
