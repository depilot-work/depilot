# task_334 — файл `/.well-known/x402list.txt`: подтвердить домен для карточки в x402-list

heal: ok — один новый статический текстовый файл в `public/.well-known/`. Смарт-контракты, `/mcp/directory`, репозиторий `unisafe-plugin`, логика оплаты, ключи, `package.json` и номера версий не затрагиваются.

**Срок: файл должен быть в проде до 2027-01-02 16:02 UTC**, потом строка подтверждения истекает.

Источник: агент продвижения (growth daily 2026-12-30 16:00), `qa-workspace/growth/channels.md`, строка x402-list.

## Симптом

Каталог платных x402-сервисов x402-list.com показывает нас под старым именем «unisafe by Envelop» и со старым адресом `https://unisafe.envelop.is`. По запросу `depilot` нас там нет.

## Доказательство (2026-12-30, ~16:05 UTC)

* `curl -s 'https://x402-list.com/api/v1/services?q=unisafe'` → `slug: unisafe-by-envelop`, `base_url: https://unisafe.envelop.is`.
* `curl -s 'https://x402-list.com/api/v1/services?q=depilot'` → только чужой `tradepilot-agent-commerce`.
* Запрос на обновление карточки принят (HTTP 201, `request_id` d3753f3a-a46e-4030-a38e-cfb966c5f639). Каталог ждёт строку подтверждения по адресу `https://unisafe.envelop.is/.well-known/x402list.txt`.
* Сейчас по этому адресу отдаётся HTML-страница сайта. Соседний `https://unisafe.envelop.is/.well-known/security.txt` отдаётся со старого домена как `text/plain`, без редиректа, и лежит в `public/.well-known/`.

## Причина

Карточку подали 26.12, до переименования продукта. Каталог меняет имя и адрес только после подтверждения домена.

## Что сделать

Создать файл `public/.well-known/x402list.txt` ровно с одной строкой и переводом строки в конце:

```
x402list-verify-3y608O0amL681O2eDdbJE-vG9GMfqi_xC-qt9B5zuf4
```

Это не секрет и не ключ доступа. Строка по замыслу каталога публикуется открыто на сайте и доказывает только владение доменом, как соседний `mcp-registry-auth`. Больше ничего не менять.

Если отдача `/.well-known/*` со старого домена задаётся явным списком путей (middleware, конфиг редиректов), добавить туда `/.well-known/x402list.txt` рядом с `security.txt`.

## Проверка

* `curl -s https://unisafe.envelop.is/.well-known/x402list.txt` → строка `x402list-verify-…`, код 200, без редиректа и без HTML.
* `npm run lint && npm run typecheck` зелёные.

Подтверждение в каталоге после выкатки отправляет агент продвижения, в этой задаче его делать не нужно.
