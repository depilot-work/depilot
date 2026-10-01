# task_153 — `next` 16.3.4 → 16.3.8: critical RCE в `next/og` (GHSA-vcvr-r3jv-pc5j), аудит-гейт CI блокирует любой следующий пайплайн

**Статус:** done · **Severity:** S2 · **Источник:** дежурный, weekly 2026-10-01 —
`qa-workspace/quality/findings/2026-10-01-next-og-rce-advisory-blocks-the-ci-gate.md`

## Симптом

2026-09-30 14:48Z опубликован адвизори **GHSA-vcvr-r3jv-pc5j** («Next.js: Remote Code Execution in `next/og`
ImageResponse», **critical**, `next >= 16.2.0, < 16.3.6`, исправлено в 16.3.6). У нас `next 16.3.4` — и в проде
(`68a1c508`), и в `master`.

1. **Прод.** Адвизори: уязвима Node-реализация `ImageResponse`, если в SVG-содержимое, атрибуты или стили попадает
   значение, которое контролирует атакующий. `src/app/manager/[chainId]/[address]/opengraph-image.tsx` работает в
   Node-рантайме и печатает в картинку `meta.name` — результат `name()` **любого** контракта по адресу из URL
   (`src/lib/server/managerMeta.ts:64-71`), `stats.totalUsdLabel` из его `tokenURI(1)` и `shortAddr(params.address)`
   (10 символов сырого сегмента URL). Маршрут публичный.
2. **CI.** `scripts/audit-gate.mjs` в джобе `test` валит пайплайн на непринятом critical. Пайплайнов после публикации
   ещё не было, но **следующий MR или мерж в `master` упадёт** на шаге `audit-gate`.

## Доказательство

```bash
$ node -p "require('next/package.json').version"
16.3.4
$ npm audit --omit=dev | tail -1
28 vulnerabilities (25 moderate, 2 high, 1 critical)        # 09-21: 0 critical
$ node scripts/audit-gate.mjs | tail -1
audit-gate: БЛОКИРУЕТ critical next
$ curl -sS -o /dev/null -w "%{http_code} %{content_type}\n" \
    https://unisafe.envelop.is/manager/42161/0xcd302d06f30f3d1bbd6fa04bd2e8bd6c3e3c477b/opengraph-image
200 image/png
```

npm: 16.3.6 (09-22), 16.3.7 (09-29), latest **16.3.8**.

Эксплуатируемость на нашем маршруте **не проверялась** (атакующий ввод в прод дежурный не шлёт); satori по
умолчанию рендерит текст путями, так что риск может быть ниже заявленного — но гейт падает в любом случае.

## Что сделать

1. `next` → `16.3.8`; `eslint-config-next` и `@next/third-parties` — тем же числом (версионируются вместе, как в
   `task_067`). `npm install`, закоммитить `package.json` + `package-lock.json`. Мажоров нет.
2. Заодно `insight/`: `npm audit fix` (3 moderate — `fast-uri`, `hono`, `ip-address`; без мажоров) — `hygiene` п.31.4
   контура.
3. Защита в глубину (дёшево, по желанию в той же ветке): в `opengraph-image.tsx` менеджера печатать `meta.name`
   только когда `meta.stats !== null` (контракт отдал наш дескриптор), строку — обрезать до печатных символов и
   ~80 знаков; `shortAddr` — только после `isAddress(params.address)`, иначе статичная подпись.
4. **Не** вносить `next` в `ACCEPTED` гейта — для critical RCE с доступным патчем это неправильный выход.

## Как проверить

1. `node -p "require('next/package.json').version"` → ≥ `16.3.6`.
2. `node scripts/audit-gate.mjs` — без «БЛОКИРУЕТ»; `npm audit --omit=dev` — 0 critical; `(cd insight && npm audit
   --omit=dev)` — 0.
3. Полный CI-набор: `npm run lint && npm run typecheck && npm run coverage && npm run build`; MR-пайплайн зелёный.
4. После деплоя: `/api/health` → `version` нового коммита; `GET /manager/42161/0xcd30…477b/opengraph-image` → 200
   `image/png`; `GET /opengraph-image` → 200.

## Решение (2026-10-01)

* `next`, `eslint-config-next`, `@next/third-parties` → `^16.3.8`; `audit-gate`: «непринятых high/critical в
  рантайме нет». `insight/`: `npm audit fix` — 0 уязвимостей.
* Защита в глубину в `opengraph-image.tsx` менеджера: имя печатается только при `meta.stats` (ответил наш
  дескриптор), очищенное до букв/цифр/пунктуации/пробелов и ≤ 80 знаков; адрес — только при `isAddress`.
* `next` в `ACCEPTED` гейта не вносился. lint, typecheck, coverage (1789), build — зелёные.
