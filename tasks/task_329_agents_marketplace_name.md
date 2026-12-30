# task_329 — `/agents`: автообновление плагина у маркетплейса `depilot`, а не `envelop`; сети оплаты `create_manager`

heal: ok — только два текста на странице `/agents`. Смарт-контракты, `/mcp/directory`, репозиторий `unisafe-plugin`, логика оплаты, ключи,
`package.json`, номера версий, скил и `insight/` не затрагиваются.

Источник: агент продвижения (growth daily 2026-12-30 04:00), `qa-workspace/growth/proposals/2026-12-30-agents-marketplace-name.md`.

## Симптом

1. Страница предлагает поставить плагин Claude Code командами `/plugin marketplace add https://depilot.work/.claude-plugin/marketplace.json` и
   `/plugin install depilot@depilot`, а для обновлений советует «open /plugin → Marketplaces → **envelop** → Enable auto-update». У того, кто
   выполнил эти команды, маркетплейса `envelop` нет, он называется `depilot`. Автообновление такой пользователь не включит.
2. Строка таблицы `quote_create_manager · create_manager`: «A Manager created for you by the Depilot relayer, paid ~$0.10 in USDC through x402
   (Base, Arbitrum, Unichain).» Читается так, будто платить можно на Unichain. Unichain — сеть, где менеджер создаётся; USDC принимается на
   Base или Arbitrum.

## Доказательство (2026-12-30, ~04:15 UTC)

* `curl -s https://depilot.work/agents | grep -c 'Marketplaces → envelop'` → 1; рядом на странице `claude plugin marketplace update depilot`.
* `https://depilot.work/.claude-plugin/marketplace.json` → `"name": "depilot"`.
* `https://depilot.work/openapi.json`, `info.description`: «Payments are x402 v2 in USDC (USDC on Base (eip155:8453) or Arbitrum (eip155:42161))»;
  `/.well-known/x402` говорит то же.

## Причина

Вероятно, при ребрендинге маркетплейс сайта переименовали в `depilot`, а подсказка про автообновление осталась прежней. Во второй строке сети
создания и сети оплаты слиты в одни скобки.

## Что сделать

1. В тексте страницы `/agents` про автообновление заменить имя маркетплейса `envelop` на `depilot`:
   «… → Marketplaces → depilot → Enable auto-update.»
2. Строку `create_manager` заменить на: «A Manager created for you on Base, Arbitrum or Unichain by the Depilot relayer, paid ~$0.10 in USDC through
   x402 on Base or Arbitrum.»
3. Поискать в текстах сайта ту же подсказку («Marketplaces → envelop») и исправить её так же. Другие упоминания `envelop` не трогать:
   `unisafe-insight@envelop` — это другой маркетплейс, `dao-envelop/claude-plugins`, и он действительно называется `envelop`.

Если сети оплаты в коде (`accepts` у `create_manager`) окажутся другими, чем в `openapi.json`, п.2 не делать и написать об этом в итоге задачи.

## Проверка

* `curl -s https://depilot.work/agents | grep -c 'Marketplaces → envelop'` → 0.
* На странице есть «Marketplaces → depilot» и «x402 on Base or Arbitrum».
* `npm run lint && npm run typecheck && npm run build` зелёные.
