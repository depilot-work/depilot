# task_279 — EIP-7702: неудавшаяся проверка сети не должна читаться как «None» / «plain account»

Заведено дежурным: `quality/findings/2026-12-01-delegation-check-failure-reads-as-none.md` (qa-workspace), S3.
Продолжение task_253. Правка — два компонента и тесты, лекарю по силам.

## Симптом

Если `eth_getCode` подключённого адреса на какой-то сети упал (RPC лежит, лимит, нода в ресинке), то:

* меню адреса показывает **«EIP-7702 delegation · None»**, метки «7702» на кнопке нет;
* попап построчно пишет «Could not check», а под списком — **«This address is a plain account on every network
  checked. Nothing to remove.»**

Делегация на непроверенной сети (в том числе sweeper по фишинговой подписи, ради которой функция и сделана)
выдаётся за чистый адрес.

## Доказательство

`origin/master` `af68da5`:

* `src/hooks/useDelegations.ts:23-30` — ошибка сети становится строкой `{ chainId, error: true }`, запрос остаётся
  успешным (`retry: false`, кэш 5 мин).
* `src/components/AccountMenu.tsx:40` — `delegated = delegations.filter((d) => d.delegate)`;
  `:43` — `… : delegated.length ? "Active · …" : delegations ? "None" : "—"`. `d.error` не смотрится.
* `src/components/DelegationDialog.tsx:140-153` — `delegated.length > 0 ? (…) : (delegations && <p>This address is a
  plain account on every network checked. Nothing to remove.</p>)`. Построчно (`:118-119`) `d.error` → «Could not
  check» — честно.
* `src/components/AccountMenu.delegation.test.tsx` — случаев «делегатов нет, часть или все сети с ошибкой» нет
  (`error: true` встречается только в тесте с найденными делегатами, `:66`).
* Реальный сбой: 11-11 01:32–07:53Z сеть 1 отвечала `-32000 historical state … not available` на чтения состояния
  (находка `2026-11-11-mainnet-down-on-node-resync-no-rpc-fallback`).

## Причина

Сводка различает только «делегат найден» и «не найден». Исход «не смогли спросить» отображается как «не найден».

## Что сделать

1. В `AccountMenu.tsx` посчитать `failed = (delegations ?? []).filter((d) => d.error)`. Статус:
   * `delegated.length` → как сейчас («Active · N networks»);
   * иначе, если `delegations` есть и `failed.length === delegations.length` → **«Could not check»**;
   * иначе, если `failed.length > 0` → **«None found · N not checked»** (или короче, но без голого «None»);
   * иначе → «None».
2. В `DelegationDialog.tsx` сводная строка «plain account on every network checked. Nothing to remove.» — только когда
   нет ни делегатов, ни ошибок. Если делегатов нет, но есть ошибки: «Could not check <сети через запятую>. Check again
   before trusting this address — a delegation there would not show.» Кнопка «Check again» уже есть.
3. Если делегаты найдены и часть сетей с ошибкой — блок «How to remove it» как сейчас, плюс та же строка о
   непроверенных сетях (неизвестная делегация может быть и там).
4. Метку «7702» на кнопке адреса не менять: она про найденные делегации.
5. Тесты в `AccountMenu.delegation.test.tsx` **дописать** (существующие 8 не трогать):
   * все сети `error: true` → в меню не «None», в попапе нет «Nothing to remove»;
   * `[{chainId:1,error:true}, {chainId:8453}]` → не «None», попап называет непроверенную сеть;
   * `[{chainId:1,delegate:STRANGER}, {chainId:42161,error:true}]` → «Active · 1 network» и строка о непроверенной сети.

## Как проверить

* `npx vitest run src/components/AccountMenu.delegation.test.tsx` — все тесты зелёные, новые среди них.
* `npm run lint && npm run typecheck && npm run coverage && npm run build` зелёные.
* Вручную (по желанию): в DevTools заблокировать `/api/rpc/1`, открыть меню адреса → не «None», попап называет
  Ethereum непроверенной.
