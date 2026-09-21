# task_123 — `Cushion.get` при холодном старте отдаёт `undefined` второму из двух одновременных запросов

**Статус:** done (2026-09-21, в master) · **Ветка:** `task/123-cushion-inflight-read` · **Находка:**
`qa-workspace/quality/findings/2026-09-21-cushion-cold-read-race-answers-a-blank-shelf.md`
· **Severity:** S3 · **Заведена:** quality-duty weekly 2026-09-21

## Симптом

Сценарий `task_115` (деплой во время отказа гейтвея) закрыт не до конца. Новый процесс, discovery
падает, два запроса `/api/pools/8453` приходят одновременно — проба `discovery:8453` из
`/api/health` и синтетика (или пользователь). Первый получает снимок с диска и `stale: true`,
второй — `{"source":"empty","pools":[]}`, HTTP 200, `max-age=60`, хотя файл снимка лежит рядом и
только что прочитан. Та же `Cushion` держит `/api/prices` (`task_078`): второму достаётся 502
вместо снимка цен.

## Доказательство

`src/lib/server/cushion.ts:33-49`:

```ts
async get(key: string): Promise<T | undefined> {
  const hit = this.mem.get(key);
  if (hit) return hit;
  if (!this.dir || this.loaded.has(key)) return undefined;
  this.loaded.add(key);                                  // ← до await: второй вызов уходит с undefined
  try {
    const raw = await readFile(fileFor(this.dir, key), "utf8");
    …
```

Воспроизведение на самом модуле (`origin/master` `c2468c9b`, 2026-09-21 08:20Z):

```bash
npx esbuild src/lib/server/cushion.ts --bundle --platform=node --format=cjs --outfile=/tmp/cushion.cjs
node -e '
const { Cushion } = require("/tmp/cushion.cjs");
const fs = require("fs"), os = require("os"), path = require("path");
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cushion-"));
  fs.writeFileSync(path.join(dir, "stable-pools-8453.json"), JSON.stringify({ pools: [1,2,3], updatedAt: 1 }));
  const c = new Cushion(dir);
  const [a, b] = await Promise.all([c.get("stable-pools,8453"), c.get("stable-pools,8453")]);
  console.log("first:", a && a.pools.length, "| second concurrent:", b && b.pools.length);
})();'
```

```
{"evt":"cushion.restored","t":1789979120543,"key":"stable-pools,8453","version":"dev"}
first: 3 | second concurrent: undefined
```

Последовательные вызовы (`await get(); await get()`) — `3 3`. В `src/app/api/pools/[chainId]/route.ts:110-124`
`undefined` от `lastGood.get` — это ветка `source: "empty"` с 200 и `max-age=60`.

Одновременность — не допущение: оба запроса падают по одним и тем же таймаутам (сабграф 5 с,
шлюз), так что два запроса, стартовавшие в одну секунду, доходят до `lastGood.get` с разницей в
миллисекунды; окно гонки — длительность `readFile` локального файла. В момент холодного старта по
ключу всегда есть как минимум два запроса: проба `/api/health` и синтетика.

## Корень

`loaded` — `Set<string>`, а нужен промис чтения на ключ: второй вызов должен **ждать** первого, а не
трактовать «уже читаем» как «уже прочитано и пусто».

## Что сделать

1. `private readonly reads = new Map<string, Promise<T | undefined>>()`. В `get`: если промис есть —
   `return this.reads.get(key)`; иначе положить промис чтения и вернуть его. `set()` по-прежнему
   ставит память как более новую (можно оставить `loaded`-семантику через уже разрешённый промис).
2. `cushion.test.ts`: тест «два одновременных `get` одного ключа при существующем файле → оба
   значения равны содержимому файла; `cushion.restored` записан один раз».
3. Заодно, в той же задаче (без отдельной находки, `qa-workspace/quality/hygiene.md` п.27):
   `set()` сейчас делает `mkdir` + `writeFile` + `rename` на **каждом** запросе, включая попадания
   в кэш (48 `/api/pools/8453` за 4 ч только от синтетики), и все писатели одного ключа делят
   `${file}.${pid}.tmp` в одном процессе. Писать только когда `updatedAt` новее записанного, и с
   уникальным именем tmp (счётчик или `randomUUID`).

## Как проверить

Воспроизведение выше печатает `first: 3 | second concurrent: 3`; новый тест зелёный
(`npx vitest run src/lib/server/cushion.test.ts`); после деплоя первый холодный старт при красном
discovery не даёт ни одного ответа `"source":"empty"` на `/api/pools/*` при непустом
`logs/snapshots/` (проверить по `docker logs` + `traefik` в минуту деплоя, либо локально:
`SNAPSHOT_DIR` со снимком, discovery отключён, два параллельных `curl`).

## Сделано (2026-09-21)

`src/lib/server/cushion.ts`: `loaded: Set` → `reads: Map<key, Promise>`; второй одновременный `get`
ждёт тот же промис. `set()` пишет на диск только когда `updatedAt` значения отличается от последнего
записанного (оба потребителя — `/api/pools`, `/api/prices` — несут `updatedAt`), tmp-файл —
`${file}.${randomUUID()}.tmp`. Значение, поставленное `set()` во время чтения файла, побеждает файл.
Тесты — `cushion.test.ts`, три новых (гонка, `set` во время чтения, отсутствие лишних записей).
Воспроизведение из задачи печатает `first: 3 | second concurrent: 3`.
