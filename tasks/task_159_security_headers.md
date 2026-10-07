# task_159 — запретить встраивание dApp в чужой iframe и убрать `x-powered-by`: прод не отдаёт ни одного заголовка безопасности

**Статус:** done · **Severity:** S3 · **Источник:** дежурный, monthly 2026-10-01 (срез «инфраструктура и деплой») —
`qa-workspace/quality/findings/2026-10-01-transaction-screens-can-be-framed-by-any-site.md`

## Симптом

Любой сайт может открыть `unisafe.envelop.is` в невидимом `<iframe>`: экраны withdraw, deposit, allocate, operators,
recenter и move. Поверх них кладётся своя вёрстка, и клик пользователя уводится на кнопку, которая открывает запрос
в кошельке (кликджекинг). От встраивания защищает один заголовок, и прод его не отдаёт. Не отдаёт он и других
базовых заголовков. Зато отдаёт `x-powered-by: Next.js`.

## Доказательство

```bash
$ curl -sS -D - -o /dev/null https://unisafe.envelop.is/app \
    | grep -iE '^(HTTP|x-frame|content-security|strict-transport|x-content-type|referrer-policy|permissions-policy|cross-origin|x-powered)'
HTTP/2 200
x-powered-by: Next.js
```

`/` и `/manager/<chain>/<addr>` показывают то же самое (2026-10-01 ~09:05Z).

* `next.config.mjs` `headers()` (`d6c07ca`) задаёт только `Cache-Control` и CORS для `/.claude-plugin/…`,
  `/.well-known/agent-skills/…` и `/skills/…`. `middleware.ts` в проекте нет.
* Cloudflare их тоже не ставит: в зоне `security_header` → `HSTS enabled:false, nosniff false`. У traefik
  middleware на роутере `unisafe` нет.
* Встраивание никому не нужно. `src/lib/wagmi.ts` подключает только `injected` (и `mock` в E2E), без Safe App
  и WalletConnect. Предпросмотр GTM открывает сайт в отдельном окне.

## Корень

Next.js по умолчанию заголовки безопасности не ставит, а в проекте их не добавляли никогда. Это не регрессия.

## Что сделать

1. `next.config.mjs`: `poweredByHeader: false`.
2. В `headers()` добавить **первым** правило на все пути:

   ```js
   {
     source: "/:path*",
     headers: [
       { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
       { key: "X-Frame-Options", value: "DENY" },
       { key: "X-Content-Type-Options", value: "nosniff" },
       { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
     ],
   },
   ```

   Next объединяет заголовки всех совпавших правил, поэтому `Cache-Control` и CORS у артефактов скила остаются.
   Проверить это нужно явно (см. «Как проверить», п.3).
3. **Только `frame-ancestors`, без полной CSP.** Полная политика с GTM, wagmi, inline-скриптами Next и
   `connect-src` на пяти RPC — отдельная работа с риском сломать аналитику и кошелёк. Если её захочется,
   это отдельная задача, и подход сначала обсудить со `stack-advisor`.
4. **HSTS не добавлять.** Владелец решил 2026-09-17 «Always Use HTTPS — не трогаем»
   (`qa-workspace/quality/findings/2026-08-17-plain-http-answers-404-not-a-redirect.md`), а HSTS — тот же вопрос.
5. Тест: `src/…/nextConfig.test.ts` (или рядом с существующими тестами конфига) вызывает `nextConfig.headers()`
   и проверяет, что у `/:path*` есть `frame-ancestors 'none'` и `DENY`, а у `/skills/:file*` остался свой
   `Cache-Control`.
6. Заголовки ставить именно в приложении, а не правилом Cloudflare. Правило из дашборда исчезает при переносе
   аккаунта и не проходит ревью. К тому же origin сейчас доступен в обход края
   (`qa-workspace` находка `2026-10-01-origin-answers-past-cloudflare-and-takes-a-forged-client-ip`).

## Как проверить

1. `npm run lint && npm run typecheck && npm run coverage && npm run build` — зелёные.
2. После деплоя на каждый из путей `/`, `/app`, `/manager/42161/0xcd302d06f30f3d1bbd6fa04bd2e8bd6c3e3c477b`,
   `/api/health`:
   ```bash
   curl -sS -D - -o /dev/null "https://unisafe.envelop.is$p" \
     | grep -ciE "^(content-security-policy: frame-ancestors 'none'|x-frame-options: deny)"   # → 2
   ```
   `curl -sS -D - -o /dev/null https://unisafe.envelop.is/ | grep -ci '^x-powered-by'` → `0`.
3. `curl -sS -D - -o /dev/null https://unisafe.envelop.is/.well-known/agent-skills/index.json` → по-прежнему
   `cache-control: no-cache` и `access-control-allow-origin: *`.
4. Ручная проверка в браузере: страница `<iframe src="https://unisafe.envelop.is/app">` с любого другого origin
   показывает пустой фрейм, а в консоли — ошибку `frame-ancestors`.
5. `visual` в CI зелёный.

## Решение (2026-10-07)

* `next.config.mjs`: `poweredByHeader: false`; первым правилом `headers()` — `/:path*` с
  `Content-Security-Policy: frame-ancestors 'none'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: strict-origin-when-cross-origin`. Полной CSP и HSTS нет — по п.3 и п.4.
* `src/lib/nextConfig.test.ts`: у `/:path*` четыре заголовка и нет HSTS; `/skills/:file*` и
  `/.well-known/agent-skills/index.json` сохранили `Cache-Control` и CORS; `poweredByHeader === false`.
* Проверка на собранном сервере и на проде — в отчёте мержа (п.2–3 «Как проверить»).

