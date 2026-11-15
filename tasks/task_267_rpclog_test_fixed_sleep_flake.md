heal: tests-rewrite

# task_267 — флак `rpcLog.test.ts`: тест ждёт асинхронную запись в файл фиксированными 20 мс

Находка дежурного: `qa-workspace/quality/findings/2026-11-15-rpclog-test-fixed-sleep-flake.md` (S3).

## Симптом

Пайплайн master **#493** (`3067993939`) на коммите `806c441` «Analytics: snapshot the GTM container after task_265»
2026-11-14 09:37Z красный: упал джоб `test` (`18030561807`), `build`/`deploy` пропущены. Коммит меняет только
`analytics/container.json`, то есть к коду и тестам отношения не имеет. Следующий пайплайн master #494 (`e3b7280e`)
зелёный на тех же тестах.

```
 FAIL  |app| src/lib/server/rpcLog.test.ts > logRpcLine > с RPC_LOG дописывает в файл — запись переживает деплой
SyntaxError: Unexpected end of JSON input
 ❯ src/lib/server/rpcLog.test.ts:80:17
     78|     logRpcLine('{"evt":"rpc.rejected","reason":"denied:eth_sendRawTran…
     79|     await settle();
     80|     expect(JSON.parse(readFileSync(f, "utf8").trim())).toMatchObject({
 Test Files  1 failed | 197 passed | 1 skipped (199)
      Tests  1 failed | 2625 passed | 1 skipped (2627)
```

Проверить: `glab api projects/83757781/jobs/18030561807/trace | grep -A8 'FAIL  |app| src/lib/server/rpcLog'`.

## Корень

Гонка в тесте, не в коде.

* `appendLine` (`src/lib/server/ndjson.ts`) — fire-and-forget: ставит `appendFile` из `node:fs/promises` в цепочку
  `tails` по файлу и возвращает `void`. Запись идёт на пуле потоков libuv.
* Тест ждёт её так: `const settle = () => new Promise((r) => setTimeout(r, 20));`, а потом сразу читает файл.
* В CI джоб `test` гоняет весь набор с покрытием v8 параллельно по воркерам, и пул потоков занят. 20 мс не хватило:
  файл был ещё пуст, `JSON.parse("")` бросил `Unexpected end of JSON input`.

Контракт `appendLine` (не стоит запроса, ошибки проглатываются) правильный, менять его не нужно. Чинить нужно ожидание
в тесте.

## Что делать

1. В `src/lib/server/rpcLog.test.ts`, тест «с RPC_LOG дописывает в файл…», заменить `await settle()` и
   немедленное чтение на ожидание с опросом:

   ```ts
   await vi.waitFor(() => {
     expect(JSON.parse(readFileSync(f, "utf8").trim())).toMatchObject({
       evt: "rpc.rejected",
       reason: "denied:eth_sendRawTransaction",
     });
   }, { timeout: 2000, interval: 10 });
   ```

   `readFileSync` на ещё не созданном файле бросит `ENOENT`, и `vi.waitFor` повторит попытку. Это нормально.
2. Найти в `src/**/*.test.ts` и `insight/**/*.test.ts` остальные места, где **после** `appendLine`/`appendRecord`
   (прямо или через `logRpcLine`, `health`-сток, `client-errors`) файл читается после фиксированной паузы
   (`setTimeout(r, N)`), и переделать их так же. Искать так: `git grep -n "setTimeout(r, " -- '*.test.ts'`, затем
   проверить, читает ли тест после этого файл. Ожидания, после которых файл не читается (например, тест «без RPC_LOG…»
   в том же файле), не трогать.
3. Код (`ndjson.ts`, `rpcLog.ts`) не менять.

`heal: tests-rewrite` стоит потому, что меняются строки существующего теста. Утверждения теста остаются теми же,
меняется только способ дождаться записи.

## Как проверить

* `npx vitest run src/lib/server/rpcLog.test.ts` зелёный.
* Стресс: `for i in $(seq 1 30); do npx vitest run src/lib/server/rpcLog.test.ts --silent || break; done` при
  параллельной нагрузке (например, одновременно `npm run coverage` во втором терминале) — 30 из 30.
* `npm run lint && npm run typecheck && npm run coverage` зелёные.
* Дежурный закрывает находку, если за неделю после выката в пайплайнах master нет падения `rpcLog.test.ts`.
