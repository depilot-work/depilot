# task_238 — мастер создания, открытый до загрузки стратегии, рисует её пулы выбранными, но деплоит без них и не того типа

**Ветка:** `task/238-wizard-late-strategy` · **Статус:** открыта
**Находка:** `qa-workspace/quality/findings/2026-11-09-create-wizard-loses-strategy-loaded-after-open.md`
**Severity:** S3 (домен C — путь создания менеджера)

## Симптом

`/app?strategy=<slug>` (task_225). Пока шаблон стратегии грузится («Loading the strategy…»), кнопка «Create manager»
уже активна. Если открыть мастер в это окно, а шаблон придёт позже:

* появятся баннер стратегии и её пулы с отметкой выбранных и залоченных (`lockedKeys`), но в `selected` их нет. На
  Review видны только добавленные руками пулы той же пары;
* `product` останется тем, что был при монтировании. Для `/app?strategy=…` без `create=` это `"stable"`. Кнопка Stable
  при этом заблокирована подписью «Not this strategy», Volatile не выбрана;
* деплой создаст менеджер не того типа и без пулов стратегии.

## Корень (подтверждён чтением кода `master` `fb7ab65`)

* `src/components/ManagersHub.tsx:93`: кнопка `disabled={!canCreate}` не ждёт шаблон. Автооткрытие (`:82–83`) ждёт,
  ручное — нет.
* `src/components/CreateManagerModal.tsx:90`: `tpl` пересчитывается на каждом рендере. Но `product` (`:99`), `name`
  (`:113`) и `selected` (`:121`) сеются из `tpl` только в инициализаторах `useState`. Пересев есть только при смене
  сети (`:128–136`, `lastChain`).

## Что сделать

1. `ManagersHub.tsx`: при `slug && tplQuery.isLoading` кнопка «Create manager» неактивна (`disabled={!canCreate || (!!slug && tplQuery.isLoading)}`).
2. `CreateManagerModal.tsx`: тем же паттерном, что `lastChain`, хранить `lastTplSlug` (`tpl?.slug`). При его смене
   пересевать `selected = seedPools(tpl)`, `product` (как в `:136`) и `name` (`tpl ? templateName(tpl) : ""`).
   Переход в «Start from scratch» уже чистит выбор (`:200`). Проверить, что новый пересев с ним не конфликтует:
   `fromScratch` даёт `tpl = undefined`, и пересев на `undefined` должен совпадать с тем, что делает `startFromScratch`.
3. Тест (vitest + testing-library, по образцу существующих тестов мастера, если они есть; иначе вынести пересев в
   чистую функцию и тестировать её): монтирование с `strategy={undefined}`, затем rerender со Volatile-стратегией на
   той же сети. Ожидание: `product === "volatile"`, в `selected` лежат все пулы шаблона.

## Как проверить

* Тест из п.3 зелёный. `npm run lint && npm run typecheck && npm run coverage && npm run build` зелёные.
* На проде `/app?strategy=<любой slug с /strategies>` с подключённым кошельком: пока висит «Loading the strategy…»,
  «Create manager» неактивна (видно в DOM: `disabled`).
