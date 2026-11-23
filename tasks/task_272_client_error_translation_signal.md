# task_272 — client-error sink: record whether the page was machine-translated (removeChild on /manager)

Заведено дежурным: `quality/findings/2026-11-23-manager-page-removechild-boundary-repeats.md` (qa-workspace), S3.

## Симптом

Пользователь открывает страницу своего менеджера и вместо неё видит экран ошибки (React error boundary).
11-22 один и тот же посетитель (Windows, Chrome 158) получил это **на каждой полной загрузке**
`/manager/42161/0x0fe0…67da` — 5 загрузок из 5 (10:12:40, 10:12:54, 10:13:07, 10:14:40, 11:56:12 UTC), и
ещё раз на `/manager/42161/0xe73a…28dc` (10:16:08). Тот же браузер на `/manager/8453/0x7f35…A410` один раз
открылся чисто, а один раз дал React #418 (hydration mismatch).

Класс не единичный: тот же `removeChild` с теми же функциями стека (`ui/uf/up`, чанк `2mx7c48cwt5tz.js`)
пришёл 11-17 и 11-19 на `/app` от трёх других клиентов (Linux Chrome 156, macOS Chrome 157) — отпечаток
`83261434a768`. Ещё раньше, 09-22, — отпечаток `6a4864521c52` на `/`.

## Доказательство

`client-errors.ndjson` на проде (версия `b6c8c47b`), записи 11-22:

```
{"kind":"boundary","type":"NotFoundError","value":"Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.","frames":[{"fn":"ui","at":"/_next/static/chunks/2mx7c48cwt5tz.js:31:116852"},{"fn":"uf","at":"…:31:118431"},{"fn":"up","at":"…:31:121045"}],"route":"/manager/:n/:hex","version":"b6c8c47b","fingerprint":"afd52867e7e0"}   ×6
{"kind":"error","type":"Error","value":"Minified React error #418; … args[]=HTML …","frames":[{"fn":"r1",…:31:46274},{"fn":"ih",…:31:97993},{"fn":"sw",…:31:139279}],"route":"/manager/:n/:hex","version":"b6c8c47b","fingerprint":"14c41b1e49b3"}   ×2
```

Каждой записи в traefik соответствует `GET /manager/…` 200 и `POST /api/client-error` 204 в ту же секунду, один
клиент `79.182.20.0/24`, один UA. Accept-Language и расширения не логируются нигде.

## Причина — гипотеза, не доказана

`removeChild … is not a child of this node` вместе с #418 у одного браузера — классическая подпись стороннего
изменения DOM до/во время гидратации: встроенный переводчик Chrome (оборачивает текстовые узлы в `<font>`) или
расширение. React потом удаляет «свой» текстовый узел, которого уже нет на месте, и падает в boundary. В коде
переводчик никак не отключён (`grep -rn "notranslate\|translate=" src` — пусто).

Доказать или опровергнуть сейчас **нечем**: sink по task_058 пишет только `type/value/frames/route/version`, а
traefik не пишет язык. Поэтому эта задача — только про сигнал. Решение «отключать ли перевод» (`translate="no"`
на корне лишает перевода всех неанглоязычных посетителей) — продуктовое, за владельцем, и в эту задачу **не
входит**.

## Что делать

1. `src/lib/report.ts` → `report()`: добавить в отправляемый объект два поля, оба вычисляются в момент ошибки и
   оба в `try`, чтобы отчёт не мог упасть:
   * `translated: boolean` — `true`, если `document.documentElement.classList` содержит `translated-ltr` или
     `translated-rtl` (так Chrome помечает переведённую страницу), **или** в `document.body` есть элемент
     `font[style*="vertical-align"]` (узлы, которые вставляет переводчик);
   * `lang: string` — `navigator.language`, как есть.
2. `src/lib/server/clientErrors.ts`:
   * в `ClientErrorInput` — `translated?: unknown; lang?: unknown`;
   * в `ClientErrorRecord` — `translated?: boolean; lang?: string`;
   * в `toRecord` пропускать по allowlist: `translated` — только если это ровно `true`/`false`; `lang` — только
     если совпадает с `/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/`, иначе поле не пишется. Ничего другого не
     добавлять. **В `fingerprint` новые поля не входят** — отпечаток должен остаться прежним для того же стека.
   * проверить, что `src/app/api/client-error/route.ts` передаёт в `toRecord` тело целиком (а не только старые
     поля); если там своё перечисление полей — добавить два новых туда же.
3. Тесты дописать (существующие не менять) рядом с текущими тестами `clientErrors`:
   * `translated: true` и `lang: "ru-RU"` доходят до записи;
   * `translated: "yes"`, `lang: "<script>"`, `lang: "x".repeat(50)` — поля в записи отсутствуют;
   * отпечаток записи с новыми полями и без них совпадает.

## Как проверить

* `npm run lint && npm run typecheck && npm run coverage` зелёные, новые тесты в отчёте.
* После выката: `curl -sS -X POST https://unisafe.envelop.is/api/client-error -H 'content-type: application/json'
  -d '{"kind":"error","name":"Error","message":"duty probe 272","stack":"at x (/a.js:1:1)","route":"/","translated":true,"lang":"ru-RU"}'`
  → 204, и в `client-errors.ndjson` последняя запись содержит `"translated":true,"lang":"ru-RU"` (снимает
  `envelop-devops`).
* Следующая запись с отпечатком `afd52867e7e0`/`83261434a768` несёт `translated` — это ответ на гипотезу,
  дежурный пишет его в находку.
