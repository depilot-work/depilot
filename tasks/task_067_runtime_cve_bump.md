# task_067 — Восемь CVE уровня high в рантайм-зависимостях, и ни одна сборка про это не спрашивает

**Ветка:** `task/067-runtime-cve-bump`
**Находка:** `qa-workspace/quality/findings/2026-08-17-runtime-deps-carry-eight-high-cves.md`
**Severity:** S2 (домен D). Вилку задаёт чек-лист: «CVE `critical`/`high` в рантайм-зависимости →
S1/S2 по эксплуатируемости»; почему не S1 — в находке.

## Симптом

`npm audit --omit=dev` — то есть только то, что уезжает в прод — даёт **29 уязвимостей: 21 moderate,
8 high**. Девять из адвизори относятся к самому Next.js 16.2.10, то есть к серверу, который прямо
сейчас держит `unisafe.envelop.is`.

`npm audit` не выполняется **нигде** в пайплайне. При этом строка `34 vulnerabilities (24 moderate,
10 high)` уже неделями печатается в логе каждого джоба — её выводит `npm ci`, и она ни на что не
влияет.

## Доказательство

Снято 2026-08-17 против `master` (`4fb7531`).

    $ npm audit --omit=dev
    …
    29 vulnerabilities (21 moderate, 8 high)

Восемь high и наличие безопасного фикса:

    $ npm audit --omit=dev --json | jq -r '.vulnerabilities | to_entries[]
        | select(.value.severity=="high")
        | "\(.key) range=\(.value.range) fixAvailable=\(.value.fixAvailable|tostring)"'
    axios            range=1.0.0 - 1.17.0                        fixAvailable=true
    nanoid           range=<=3.3.17                              fixAvailable=true
    next             range=9.3.4-canary.0 - 16.3.0-preview.10    fixAvailable=true
    postcss          range=<=8.5.22                              fixAvailable=true
    sharp            range=<0.35.0                               fixAvailable=true
    socket.io-parser range=4.0.0 - 4.2.6                         fixAvailable=true
    viem             range=<=0.0.0-wagmiv2-… || 0.2.2 - 2.54.1   fixAvailable={"name":"wagmi","version":"3.7.6","isSemVerMajor":true}
    ws               range=8.0.0 - 8.20.1                        fixAvailable={"name":"wagmi","version":"3.7.6","isSemVerMajor":true}

Что стоит и что доступно **внутри текущего semver-диапазона**:

    $ npm outdated
    Package   Current    Wanted    Latest
    next      16.2.10    16.3.1    16.3.1
    viem       2.53.1   2.55.17   2.55.17
    postcss    8.5.15    8.5.26    8.5.26
    react      19.2.7    19.2.8    19.2.8
    wagmi      2.19.5    2.19.5     3.7.6

Адвизори Next.js (все девять):

    Middleware / Proxy bypass in App Router applications using Turbopack and single locale
    Denial of Service in App Router using Server Actions
    Server-Side Request Forgery in Server Actions on custom servers
    Cache confusion of response bodies for requests with bodies
    Cache confusion of response bodies for requests with bodies containing invalid UTF-8 byte sequences
    Unbounded Server Action payload in Edge runtime
    Server-Side Request Forgery in rewrites via attacker-controlled destination hostname
    Denial of Service in the Image Optimization API using SVGs
    Unauthenticated disclosure of internal Server Function endpoints

## Что из этого к нам применимо (проверено по коду, а не предположено)

**Не применимо:**

* «DoS in Image Optimization API using SVGs» — `next/image` используется только для локальных
  ассетов (`src/app/page.tsx`, `src/components/Header.tsx`); `remotePatterns` и `dangerouslyAllowSVG`
  не сконфигурированы, иконки токенов и цепочек идут обычным `<img>` (`TokenIcon.tsx:9`,
  `ChainIcon.tsx:21`, `ManagerCard.tsx:46`);
* «SSRF in Server Actions on custom servers» и «Unbounded Server Action payload in Edge runtime» —
  ни custom server, ни Edge runtime не используются.

**Применимо и существенно:**

* **«Cache confusion of response bodies for requests with bodies»** (и вариант с невалидным UTF-8) —
  прямо про нашу поверхность: `POST /api/rpc/<chainId>` и `POST /api/client-error` принимают тело,
  а `unstable_cache` используется по всему приложению. Складывается с открытой находкой
  `2026-08-10-rpc-proxy-unhardened` (`task_046`: прокси пропускает наверх любой метод);
* `sharp` 0.34.5 — унаследованные CVE libvips, оптимизатор картинок Next вызывает его на проде;
* `viem` 2.53.1 и `ws` — клиентский кошельковый путь, то есть код, исполняющийся в браузере рядом с
  подписанием транзакций.

## Что делать

**Только пункт 1 входит в эту задачу. Пункт 2 — явно за её границей.**

### 1. Бампы внутри semver-диапазона (эта задача)

    npm i next@16.3.1 eslint-config-next@16.3.1 @next/third-parties@16.3.1
    npm i viem@2.55.17
    npm audit fix          # БЕЗ --force: подтянет postcss, axios, nanoid, socket.io-parser, sharp

`next`, `eslint-config-next` и `@next/third-parties` версионируются вместе — бампить их одним
числом, иначе `eslint-config-next` начнёт ругаться на правила из другой минорной.

Ожидаемый результат: **8 high → 2 high**. Остаются `viem` и `ws` в нижних копиях под
`@walletconnect/utils`, которые тянет wagmi 2.

### 2. Чего в этой задаче делать НЕЛЬЗЯ

* **`npm audit fix --force`** — он утащит `wagmi` в 3.x без плана миграции. Именно от этого
  предостерегает `qa-workspace/quality/checklists/code.md`: «обновление всегда отдельная задача,
  никогда не заодно».
* **`wagmi 2 → 3`** — мажор, уже стоит отложенным пунктом в `qa-workspace/quality/hygiene.md` п.7
  вместе с Node 22, Tailwind 4 и TypeScript 7. Остаточные два high после п.1 закрываются им и до тех
  пор считаются **принятым риском** — так и записать в MR, чтобы следующий прогон не заводил находку
  повторно.
* **`react` 19.2.7 → 19.2.8, `tailwindcss`, `typescript`, `eslint`** — они не в списке уязвимых,
  трогать их «пока мы тут» не надо: это лишний диф в MR, который придётся откатывать целиком, если
  бамп Next пойдёт не так.

### 3. Ворота, без которых через месяц будет то же самое

В `.gitlab-ci.yml`, джоб `test`, добавить в цепочку шаг:

    npm audit --omit=dev --audit-level=high

Он падает **только** на high/critical в рантайме: dev-зависимости и moderate его не трогают, то есть
он не создаёт шума, ради которого его отключат через неделю. Ставить после `npm ci` и до `npm run
lint` — тогда причина падения видна первой строкой, а не в конце трёхминутного лога.

## Как проверить, что починено

1. `npm audit --omit=dev` → в итоговой строке **не более 2 high**, 0 critical.
2. `npm run lint && npm run typecheck && npm run coverage && npm run build` — зелено.
3. Ворота работают: временно вернуть `next@16.2.10` в ветке — джоб `test` обязан упасть на шаге
   `npm audit`, а не дойти до `build`.
4. После деплоя: `curl -s https://unisafe.envelop.is/api/health | jq -c '{status, version, n:(.checks|length)}'`
   → `status: "ok"`, `version` = новый sha, число проб прежнее (**11**).
5. `curl -s https://unisafe.envelop.is/api/pools/8453 | jq -c '{source, n:(.pools|length)}'` →
   `source: "subgraph"`, непустой список: бамп Next не должен задеть серверные роуты с ключом
   The Graph.

## Порядок относительно других задач

Делать **после** `task_068` (сборка перестаёт зависеть от `fonts.gstatic.com`). Причина
практическая: пока джоб `visual` не поднимается, проверить, что бамп Next не сдвинул вёрстку,
нечем — а минорная Next вполне может её сдвинуть. Если `task_068` почему-то откладывается, бамп
всё равно можно делать, но тогда в MR надо честно написать, что визуальная регрессия не проверена.
