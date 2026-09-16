# task_113 — Экраны менеджера называют стейблкоиновым любой менеджер, включая волатильный

> Заведена дежурным как `task_091` (ветка `quality/*`, не в `master`); номер уже был занят
> продуктовой линией, при мерже в `master` 2026-09-16 перенумерована в `task_113`.

**Заведена:** 2026-09-07 дежурным по качеству (`weekly`).
**Находка:** `qa-workspace/quality/findings/2026-09-07-manager-screens-still-call-every-manager-a-stablecoin-one.md`
**Severity:** S3 · **Домен:** C (клиентский UX) · **Охват:** все волатильные менеджеры, все сети.

## Симптом

Страница волатильного менеджера в одном документе утверждает про себя две противоположные вещи:

```
<title>Envelop Volatile LP Manager · 0x6072…264b</title>
<meta name="description" content="Envelop Volatile LP Manager — a stablecoin LP manager on Arbitrum One,
      earning auto-compounding fees via unisafe.">
```

Та же строка уходит в `og:description` и `twitter:description` — это текст, который видит человек,
получивший ссылку на менеджер в мессенджере.

Второе место — пустое состояние портфеля, первый экран только что созданного менеджера:

```
No open positions yet. Use Allocate to deploy idle stablecoins into pools.
```

На волатильном менеджере в пулах не стейблкоины, а любая пара Uniswap v4.

## Доказательство

Прод, 2026-09-07, менеджер `arb-vol` `0x60723973ABF3BBC2ce7EB4400B728390D55e264b` (Arbitrum One):

```bash
$ curl -sS https://unisafe.envelop.is/manager/42161/0x60723973ABF3BBC2ce7EB4400B728390D55e264b \
    | grep -o -e '<title>[^<]*</title>' -e 'name="description" content="[^"]*"'
<title>Envelop Volatile LP Manager · 0x6072…264b</title>
name="description" content="Envelop Volatile LP Manager — a stablecoin LP manager on Arbitrum One, earning auto-compounding fees via unisafe."
```

## Корень

Две безусловные строки, обе печатаются там, где тип менеджера уже известен.

**1. `src/app/manager/[chainId]/[address]/layout.tsx:24`**

```ts
const description = `${name} — a stablecoin LP manager on ${meta.chainName ?? "Uniswap v4"}, earning auto-compounding fees via unisafe.`;
```

`name` приходит из `getManagerMeta` и потому верен («Envelop Volatile LP Manager»); слово
`stablecoin` вписано в шаблон. Строка расходится в три поля: `description` (строка 29),
`openGraph.description` (31), `twitter.description` (32).

**2. `src/app/manager/[chainId]/[address]/page.tsx:243`**

```tsx
<Notice>No open positions yet. Use Allocate to deploy idle stablecoins into pools.</Notice>
```

Тремя строками выше, в 238-й, уже стоит `onRecenter={isVol ? () => setRecenterTarget(p) : undefined}`
— признак `isVol` доступен в той же области видимости.

**Датировка.** Строка описания написана `6d577bd` 2026-06-29 (`feat(seo): per-manager OG card`),
поддержка Volatile приехала `7d392f0` 2026-07-21. То есть утверждение ложно **48 суток**.

**Почему не поймали.** Комментарий в самом `layout.tsx:39-41` фиксирует, что чистка устаревших
упоминаний стейбл-продукта уже проводилась («still naming the product "StableLP", which it has not
been since Volatile shipped») — и прошла мимо строки, стоящей пятнадцатью строками выше в том же
файле. Еженедельная проверка дрейфа копий (`grep` по `copied|mirrors|keep in sync`) эти места не
видит по построению: она ищет дублирование кода, а разъехались копирайтные строки.

## Что делать

**Сделать текст не зависящим от класса актива, а не ветвить по `isVol`.** Тип уже назван в `name`
менеджера, повторять его вторым словом незачем — и тогда третий тип менеджера не потребует третьей
правки.

1. `layout.tsx:24` →

   ```ts
   const description = `${name} — an NFT-owned LP manager on ${meta.chainName ?? "Uniswap v4"}, earning auto-compounding fees via unisafe.`;
   ```

2. `page.tsx:243` →

   ```tsx
   <Notice>No open positions yet. Use Allocate to deploy idle balances into pools.</Notice>
   ```

3. **Тест вместе с правкой** (сейчас оба места не покрыты ничем): `generateMetadata` для менеджера,
   у которого `name` содержит `Volatile`, не даёт в `description` подстроки `stablecoin`.

**Не чинить только описание** — пустое состояние видно чаще: оно на экране, а описание в шапке
документа.

**Соседей проверять выборочно.** `grep -rn "stablecoin" src/` даёт ещё восемь вхождений; семь из них
на лендинге и в `opengraph-image.tsx` **корректны** — лендинг продаёт оба продукта и говорит об этом
прямо (`page.tsx:55`: «Any Uniswap v4 pair, not just stablecoins»). Править нужно только то, что
печатается на экранах менеджера.

## Как проверить

```bash
# 1. волатильный менеджер: слова не осталось
curl -sS https://unisafe.envelop.is/manager/42161/0x60723973ABF3BBC2ce7EB4400B728390D55e264b \
  | grep -c 'a stablecoin LP manager'          # ожидание 0

# 2. пустое состояние: подстроки нет в теле страницы
curl -sS https://unisafe.envelop.is/manager/42161/<волатильный-без-позиций> \
  | grep -c 'idle stablecoins'                 # ожидание 0
```

3. **Регресс на стейбл-менеджере:** описание осталось осмысленным и ничего не потеряло.
4. `npm run coverage` — новый тест зелёный, покрытие не упало.

## Границы задачи

* Лендинг не трогаем: его копия про стейблкоины верна и согласована с `task_053`.
* `opengraph-image.tsx` не трогаем по той же причине.
* Ветвление UI по типу менеджера в этой задаче не вводится — только текст.

## Сделано 2026-09-16 (ветка `task/113-manager-copy`)

`layout.tsx`: слова карточки вынесены в чистую `managerMetadata()`; шаблон — «`<name>` — an NFT-owned
Uniswap v4 LP manager on `<chain>`, earning auto-compounding fees via unisafe» (без сети — без «on»);
класс актива называет только имя менеджера. `page.tsx`: «deploy idle balances into pools». Тест:
Volatile-менеджер — ни одно из трёх описаний не содержит `stablecoin`, заголовок сохранён.

**Проверка после деплоя:** `curl -sS https://unisafe.envelop.is/manager/42161/0x60723973ABF3BBC2ce7EB4400B728390D55e264b | grep -o 'name="description" content="[^"]*"'` — без `stablecoin`.
