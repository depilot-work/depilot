# task_163 — Аудит-гейт CI блокирует `sharp` и `source-map-js`: две новые high-уязвимости под `next`

**Статус:** done · **Severity:** S3 (блокирует деплой, в рантайме не эксплуатируется у нас напрямую) ·
**Источник:** пайплайн #375 (2026-10-07, мерж `task_161`/`task_162`), джоба `test`.

## Симптом

Пайплайн #375 на `master` красный: `test` падает на `node scripts/audit-gate.mjs`, `deploy` и `visual`
пропущены. Код задач 161/162 тут ни при чём — локально `lint`/`typecheck`/`coverage`/`build` зелёные.

## Доказательство

```
audit-gate: БЛОКИРУЕТ high     sharp
audit-gate: БЛОКИРУЕТ high     source-map-js
```

`npm audit --omit=dev`:

* `sharp <0.35.5` — GHSA-wq5f-xc86-pv6w (CVE-2026-96889, уязвимость в зависимости librsvg); у нас `0.35.4`.
* `source-map-js >=1.0.0 <1.2.2` — GHSA-68fv-2mgg-jv7q (event-loop DoS через смещения секций indexed
  source map); у нас `1.2.1`.

Обе транзитивные: `next@16.3.8 → sharp@0.35.4`, `next → postcss@8.5.23 → source-map-js@1.2.1`. Advisory
вышли после #374 (10-01), поэтому прошлый пайплайн был зелёным.

## Что сделано (2026-10-07)

* `npm update sharp source-map-js` — только lockfile, в пределах semver-диапазонов `next`/`postcss`:
  `sharp` 0.35.4 → 0.35.5 (+ `@img/sharp-libvips-*` 1.3.3 → 1.3.4 — там и фикс librsvg), `source-map-js`
  1.2.1 → 1.2.2. Других пакетов в диффе lockfile нет. `ACCEPTED` в `audit-gate.mjs` не трогался.
* `node scripts/audit-gate.mjs` — «непринятых high/critical в рантайме нет (принято: 2)».
* `npm run lint && npm run typecheck && npm run coverage && npm run build` — зелёные, 1814/1814.

## Как проверить

1. Пайплайн на `master` после мержа — `test` зелёный, `deploy` прошёл.
2. `npm ls sharp source-map-js` — `0.35.5` / `1.2.2`.
