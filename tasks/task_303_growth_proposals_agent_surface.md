# task_303 — агентские поверхности: три зависших предложения агента продвижения

heal: ok

Источник: `qa-workspace/growth/proposals/` — предложения 2026-12-09…2026-12-17, которые две недели ждали, пока
«интерактивная сессия оформит задачу», и не дождались (разбор причины — task_302). Решение 2026-12-23: делать.

## Симптом

Агенты и каталоги видят про нас устаревшее или неполное:

1. `llms.txt` не называет карточку в каталоге Anthropic. `/agents` её называет, а агент, который читает только
   `llms.txt`, не узнаёт о read-only входе.
2. `executor_cancel` помечен `destructiveHint: false`. Он останавливает облачного Исполнителя для менеджера, то есть
   отменяет услугу, за которую заплачено. `watch_cancel` помечен `true`. INITE Atlas ставит нам это в минус.
3. JSON-LD на `/agents`: узел `#mcp-http` объявлен `isAccessibleForFree`, хотя создание менеджера, Сторож и Исполнитель
   платные (x402). У `Organization` нет `alternateName` и ссылок на карточки каталогов.

## Доказательство

* `curl -s https://unisafe.envelop.is/llms.txt | grep -c claude.ai/directory` → 0 (2026-12-23);
  `src/app/(marketing)/agents/page.tsx` → 2.
* `insight/agent/executor.ts`: `executor_cancel` — `destructiveHint: false, idempotentHint: true`.
* Предложения: `growth/proposals/2026-12-09-claude-directory-link.md`, `2026-12-17-executor-cancel-hint.md`,
  `2026-12-16-agents-jsonld.md`.

## Что сделать

1. `public/llms.txt`, раздел AI agents: пункт
   `- [Claude directory connector](https://claude.ai/directory/connectors/unisafe): read-only /mcp/directory, 5 tools`
   рядом с полным `/mcp`.
2. `executor_cancel`: `destructiveHint: true`. Остальные пометки не трогать. Тест на пометку.
3. JSON-LD `/agents`:
   * у `#mcp-http` убрать `isAccessibleForFree` (или `false`), в `description` — что чтение бесплатно и без ключа, а
     создание менеджера, Сторож и Исполнитель оплачиваются в USDC по x402;
   * `Organization`: `"alternateName": ["unisafe by Envelop", "Envelop unisafe"]`, в `sameAs` —
     `https://claude.ai/directory/connectors/unisafe`, `https://github.com/dao-envelop/uniswap-v4-lp-mcp`,
     `https://gitlab.com/envelop/protocol-v2/stablelp-ui`.

**Не трогать:** `insight/agent/directory.ts` и всё, что отдаёт `/mcp/directory` (каталоги Anthropic и OpenAI, риск
повторной модерации); репозиторий `dao-envelop/unisafe-plugin`.

## Проверка

* Тесты insight и страницы `/agents` зелёные; `executor_cancel` в `tools/list` полного `/mcp` — `destructiveHint: true`.
* `/mcp/directory` `tools/list` не изменился (5 инструментов, те же пометки).
* После выкатки: `curl -s https://unisafe.envelop.is/llms.txt | grep -c claude.ai/directory` ≥ 1.
