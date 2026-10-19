# task_179 — `/v2/usage`: счётчики на null-prototype, чтобы имя инструмента `constructor` не превращало число в строку

**Статус:** done 2026-10-19 · **Severity:** S3 · **Ветка:** `task/179-usage-null-prototype-buckets`

**Источник:** находка дежурного `qa-workspace/quality/findings/2026-10-19-usage-counter-turns-into-a-string-on-a-prototype-tool-name.md`
(weekly 2026-10-19, S3, домен D). **Код:** `insight/usage.ts` (task_171).

## Симптом

`/v2/usage` — метрика плана «unisafe в поле зрения агентов»: клиенты MCP по `initialize`, вызовы по `tools/call`,
чтения по `resources/read` за UTC-сутки. Анонимный `POST /mcp` с `{"method":"tools/call","params":{"name":"constructor"}}`
записывает в суточный счётчик вместо числа строку `"function Object() { [native code] }1"`, и каждый следующий
такой вызов дописывает к ней `1`. Строка уходит в файл (`flush`), переживает рестарт и отдаётся публично.
С `toString`, `valueOf`, `hasOwnProperty`, `isPrototypeOf` и т.п. — то же самое; `__proto__` теряет счёт молча.
Так же ведут себя `initialize` (имя клиента) и `resources/read` (URI).

## Доказательство

```bash
$ npx tsx -e 'import { makeUsage } from "./insight/usage.ts"; const u = makeUsage();
  for (const n of ["constructor","constructor","toString","__proto__","rank_pools"])
    u.record({method:"tools/call",params:{name:n}});
  const d = u.recent(1)[0]; console.log(JSON.stringify(d.tools)); console.log(Object.keys(d.tools));'
{"constructor":"function Object() { [native code] }11","toString":"function toString() { [native code] }1","rank_pools":1}
[ 'constructor', 'toString', 'rank_pools' ]
```

Запущено 2026-10-19 на `origin/master` `0878a90`. На проде намеренно не воспроизводилось: это запись мусора в
боевой счётчик. Сегодняшний `/v2/usage?days=14` чистый.

## Корень

`insight/usage.ts`:

* `:31–32` `clean()` пропускает `[\w.@/:+-]` — прототипные имена проходят как есть. Это правильно: фильтровать
  алфавит не значит фильтровать имена;
* `:34–37` `bump()`: `key in bucket` и `bucket[key] ?? 0` идут по цепочке прототипов обычного `{}`;
  `Object.prototype.constructor + 1` — конкатенация строк;
* `:55` новые бакеты — литералы `{}`; `:46` файл читается `JSON.parse` в обычные объекты;
* `insight/server.ts:179` `usage.record(body)` стоит до любой проверки MCP-запроса.

## Что делать

1. Бакеты `initialize` / `tools` / `resources` создавать через `Object.create(null)` (тип оставить
   `Record<string, number>`), существование ключа проверять через `Object.hasOwn(bucket, key)`.
   Альтернатива — `Map` с сериализацией в объект в `flush`/`recent`. Выбрать то, что меньше трогает API
   `recent()`: его форма — контракт `/v2/usage`, её не менять.
2. При чтении файла (`:44–50`) перекладывать каждый бакет в null-prototype объект и **отбрасывать значения,
   которые не проходят `Number.isFinite`**: испорченная строка могла попасть в файл на проде ещё до выкладки.
3. `days` (словарь по датам) — тоже null-prototype или проверка формы ключа `^\d{4}-\d{2}-\d{2}$` при чтении:
   ключи там наши, но файл читается с диска.
4. В этой задаче не делать перенос `record()` после валидации и счёт только зарегистрированных инструментов.
   Это отдельная, меньшая проблема (200 выдуманных имён в сутки выталкивают настоящие в `other`). Она записана в
   `qa-workspace/quality/hygiene.md` п.41.1 и решается отдельно, если захочется.

## Как проверить

1. `insight/usage.test.ts`: `record` по `tools/call` с именами `constructor`, `toString`, `valueOf`, `__proto__`,
   `hasOwnProperty` → в `recent(1)[0].tools` пять ключей, каждый `=== 1`, `typeof` — `number`. То же для
   `initialize` (`clientInfo.name: "constructor"`) и `resources/read` (`uri: "__proto__"`).
2. Тест на чтение: файл `{"2026-10-19":{"requests":3,"initialize":{},"tools":{"constructor":"function Object() { [native code] }1","rank_pools":2},"resources":{}}}`
   → `recent()` отдаёт `tools: { rank_pools: 2 }` (испорченное значение отброшено), без исключения.
3. Существующий тест `MAX_KEYS` (`usage.test.ts:35–45`) зелёный.
4. `npm run lint && npm run typecheck && npm run coverage`, typecheck `insight`; пайплайн зелёный.
5. После деплоя: `curl -s https://unisafe.envelop.is/v2/usage?days=14` — во всех бакетах всех суток значения
   числовые.

## Что сделано (2026-10-19)

* `insight/usage.ts`: бакеты создаются `bucketOf()` = `Object.create(null)`, `bump()` проверяет ключ через
  `Object.hasOwn` — `constructor`/`toString`/`__proto__` считаются как обычные имена. Тип `Record<string, number>`
  и форма `recent()` (контракт `/v2/usage`) не менялись.
* Чтение файла — `loadDays()`: только ключи `YYYY-MM-DD`, каждый бакет перекладывается в null-prototype объект,
  значения не `Number.isFinite`/отрицательные отбрасываются, `requests` не-число → 0; не-объект в файле → старт с нуля.
  Словарь `days` тоже null-prototype.
* `insight/usage.test.ts`: +4 теста — прототипные имена в `tools`/`initialize`/`resources` (все `number`),
  flush+рестарт с такими ключами, чистка испорченного файла (пример из «Как проверить» п.2), файл-массив/битый JSON.
* П.4 (record после валидации) не делался — как и сказано, отдельно (`hygiene.md` п.41.1).
* Прод до выкладки проверен read-only: `curl /v2/usage?days=35` — 6 суток (10-14…10-19), все значения числовые;
  разовая чистка файла не нужна (а понадобись — `loadDays` отбросит мусор при старте).
