# task_286 — связать unisafe с envelop.is в structured data

Статус: бэклог (заведено 2026-12-08 по перезапуску лендинга envelop.is, niftsy-landing #105–#108).

## Симптом
`src/components/seo/JsonLd.tsx` → `organizationSchema()` описывает unisafe как `Organization` с
`sameAs: [ENVELOP_URL]`. `sameAs` по schema.org значит «это та же сущность», а unisafe — продукт
Envelop, не сама Envelop. Поисковики и AI-поиск склеивают или путают сущности.

## Что есть на другой стороне
С 2026-12-08 главная envelop.is публикует `@graph` с
- `Organization` `@id: https://envelop.is/#organization` (name Envelop, foundingDate 2021);
- `SoftwareApplication` `@id: https://unisafe.envelop.is/#app` с `publisher` → `https://envelop.is/#organization`.

Проверить: `curl -s https://envelop.is/ | grep -A3 '"@id": "https://envelop.is/#organization"'`.

## Что сделать
1. В `organizationSchema()` убрать `sameAs: [ENVELOP_URL]`, добавить
   `parentOrganization: { "@id": "https://envelop.is/#organization" }` (или вместо отдельной
   Organization для unisafe ссылаться на Envelop как на `publisher`).
2. В `softwareAppSchema()` добавить `publisher: { "@id": "https://envelop.is/#organization" }`.
   `@id` приложения оставить `https://unisafe.envelop.is#app` — сверить написание со стороной
   envelop.is (`https://unisafe.envelop.is/#app`, со слэшем) и выровнять одно из двух.
3. `offers: price 0` — проверить, честно ли это при 10% комиссии с заработанных fees; если нет — убрать.

## Критерий
- Rich Results Test / validator.schema.org без ошибок для `/`.
- `sameAs` с envelop.is больше нет; `publisher`/`parentOrganization` указывают на `https://envelop.is/#organization`.
