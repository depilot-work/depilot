# Тесты в stablelp-ui

Правила для того, кто меняет код в этом репозитории, человека или агента: какие тесты здесь есть,
где они лежат, что из них что-то блокирует и что прогнать до коммита.

## Слои

| Слой | Где | Чем | Что проверяет | Запуск |
|---|---|---|---|---|
| Unit | рядом с кодом: `src/lib/**/x.test.ts`, `insight/**`, `mcp/**`, `scripts/**` | Vitest | чистые функции: planner, цены, разбор ответов, ошибки, retry/fallback | `npx vitest run <путь>` |
| Component / hook | рядом с кодом: `src/components/**/X.test.tsx`, `src/hooks/**` | Vitest + Testing Library, jsdom | состояния UI: loading, empty, error, pending, confirmed; owner и не-owner; неверная сеть | `npx vitest run <путь>` |
| Route | `src/app/**/route.test.ts` | Vitest | API-маршруты Next: запрос, ответ, коды ошибок | `npx vitest run src/app` |
| Цепочка (fork) | пока один тест: `insight/relayer/fork.test.ts` | Vitest + anvil + viem | настоящие контракты на форке Arbitrum: receipt, события, состояние | нужен `anvil` в PATH и `ARBITRUM_RPC_URL`, иначе тест пропускается |
| Wallet e2e | `e2e/wallet/` | Playwright + настоящий MetaMask + форк | сценарии пользователя с подписью транзакций | `npm run test:e2e`, подробности в `e2e/wallet/README.md`. Набор только начат |
| Visual | `e2e/visual.spec.ts`, снимки в `e2e/visual.spec.ts-snapshots/` | Playwright, mock-кошелёк, записанные ответы API | что вёрстка ключевых страниц не сдвинулась | `npm run test:visual:ci`, подробности в `e2e/README.md` |

Vitest делит наборы на проекты в `vitest.config.ts`: `app` (jsdom, `src/**`), `insight`, `scripts`, `mcp`
(node). Один проект: `npx vitest run --project insight`.

Visual — это проверка вёрстки, а не функциональный e2e: кошелёк там ненастоящий, транзакции не
подписываются, данные — из `e2e/fixtures/visual-api.json`. Зелёный visual не говорит, что сценарий
работает.

## Что блокирует

- **Ветка `master`**: джоба `test` (`.gitlab-ci.yml`) — audit-gate, lint, typecheck, `npm run coverage`
  с порогами, сборка сайта, MCP и insight. Красная `test` останавливает деплой. Это единственный
  обязательный прогон.
- **Visual на `master`** идёт **после** деплоя и с `allow_failure: true`: это сигнал, а не гейт
  (решение и причины — в комментариях `.gitlab-ci.yml` и task_085). Красный прогон пишет в
  Envelop-WatchDog, но прод уже обновлён. Поэтому снимки проверяет автор изменения до коммита
  (см. ниже).
- **В MR** обе джобы запускаются только кнопкой и merge не блокируют.
- Fork-тест в CI всегда пропускается: в образе `node:*-alpine` нет anvil.
- Wallet e2e в CI не запускаются.

## До коммита

1. `npm run lint` и `npm run typecheck`; для insight — `(cd insight && npm run typecheck)`.
2. Тесты того, что менял: `npx vitest run <папка>`. Перед MR — `npm run coverage` целиком.
3. **Изменил то, что видно на странице** (разметку, стили, тексты, новый блок, порядок секций) —
   прогони `npm run test:visual:ci` до коммита. Если снимок сдвинулся намеренно, посмотри
   `test-results/**/*-actual.png`, убедись, что изменилось только задуманное, обнови снимки
   (`npm run test:visual:ci:update`, можно с `-- --grep=<маршрут>`) и закоммить их **в том же
   коммите**, что и правку. Иначе `master` останется с красным visual, и это заметят только после
   деплоя (так было с task_306: блок «Related strategies» на странице стратегии без новых снимков).
4. Visual гоняется только в контейнере (`:ci`) — локальные шрифты дают другие пиксели. Не запускай
   его параллельно с другими проверками в том же дереве: обе ставят зависимости в один `node_modules`.
5. Изменил то, что страница запрашивает (новый вызов, новый маршрут API) — перезапиши fixtures:
   `VISUAL_RECORD=1`, см. `e2e/README.md`.
6. Изменил текст скила (`mcp/plugin/skills/**`) — `npm run build` и `(cd mcp && npm run check:skill)`;
   изменил `references/product.md` — ещё `npm run gen:site-corpus`.

## Coverage

`npm run coverage` считает процент только по `src/lib/**` и `config/**` (пороги в `vitest.config.ts`:
85 / 85 / 85 / 75). Компоненты, hooks и `src/app` тестами выполняются, но в процент не входят:
высокое покрытие говорит о доменной логике, а не об интерфейсе.

## Как писать тесты

### Где класть

- Тест рядом с файлом: `Foo.tsx` → `Foo.test.tsx`, `bar.ts` → `bar.test.ts`.
- Данные для тестов — в `__fixtures__/` рядом с кодом (`src/lib/data/__fixtures__/`, `mcp/__fixtures__/`).
  Запись с прода — без RPC-URL, ключей и чужих персональных данных; проверь файл перед коммитом.
- Тест, которому нужна внешняя среда (anvil, RPC), пропускается сам, если её нет
  (`describe.skipIf(...)`, как в `insight/relayer/fork.test.ts`), и пишет в комментарии, что ему нужно.

### Селекторы

По порядку предпочтения, в Testing Library и в Playwright:

1. `getByRole(role, { name })` — когда текст кнопки или заголовка и есть то, что проверяем.
2. `getByLabelText` / placeholder — для полей ввода.
3. `getByTestId` — когда проверяем поведение, а не надпись, и для сложных динамических узлов:
   суммы, строки таблиц, карточки. Имя — по смыслу (`result-total`, `create-manager-submit`), не по
   вёрстке.
4. CSS-классы — только для масок в visual (`.num`, `.dot-live`) и проверок раскладки. Не как
   функциональный локатор.

Не ищи по тексту динамические финансовые значения (`getByText("$1,414.95")`): проверяй значение через
testid-узел и `toHaveTextContent`.

### Page Object

Page Object — только в Playwright (`e2e/wallet/pages/`). В component-тестах его не вводим: компонент
рендерится и проверяется прямо в тесте.

### Детерминизм

- Время — фиктивные таймеры Vitest (`vi.useFakeTimers()`), не `setTimeout` и не ожидание по часам.
- Сеть — мок `fetch` или записанный fixture. Тест в CI не ходит в настоящий RPC и внешние API
  (исключение — fork-тест, который без RPC пропускается).
- В Playwright — ожидание состояния (`expect(...).toBeVisible()`, `toHaveText`), не `waitForTimeout`.
- Тест не зависит от порядка: каждый готовит своё состояние сам.
