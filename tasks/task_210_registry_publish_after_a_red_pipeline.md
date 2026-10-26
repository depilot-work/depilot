# task_210 — MCP Registry отстаёт от прода: джоба `mcp-registry` теряет публикацию, если пайплайн бампа покраснел

**Статус:** сделано (26.10); реестр догонит прод первым пайплайном master после мержа (insight 0.5.1).

Находка контура качества: `qa-workspace` `quality/findings/2026-10-26-registry-entry-stuck-at-0-4-2-after-a-red-pipeline.md`
(S3, домен E §3а «карточка и реестр — версии совпадают», weekly 2026-10-26).

## Симптом

С 10-25 16:13Z прод отвечает `serverInfo.version` **0.5.0** (task_199 `get_prices`, task_208). В официальном MCP Registry
последняя версия `is.envelop.unisafe/insight` — **0.4.2** (опубликована 10-22 07:58Z, `isLatest: true`). Агенты, которые
находят нас через реестр (план 10-14), видят описание без `get_prices`. Сама джоба ни разу не покраснела: она просто не
запускалась.

## Доказательство (2026-10-26 ≈ 08:00Z)

```bash
$ curl -s "https://registry.modelcontextprotocol.io/v0/servers?search=unisafe" \
    | jq -r '.servers[] | "\(.server.version) \(._meta."io.modelcontextprotocol.registry/official".isLatest)"'
0.3.0 false
0.4.0 false
0.4.1 false
0.4.2 true
$ curl -s -o /dev/null -w "%{http_code}\n" \
    "https://registry.modelcontextprotocol.io/v0.1/servers/is.envelop.unisafe%2Finsight/versions/0.5.0"
404
$ git show origin/master:insight/server.json | jq .version         # "0.5.0"
$ git show origin/master:insight/package.json | jq -r .version     # 0.5.0
$ curl -s -X POST https://unisafe.envelop.is/mcp -H 'content-type: application/json' \
    -H 'accept: application/json, text/event-stream' \
    -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"deploy-check","version":"0"}}}' \
    | jq -c .result.serverInfo
{"name":"envelop-lp-insight","version":"0.5.0"}
```

Пайплайны `master` (`glab api …/pipelines/<id>/jobs`):

| Пайплайн | Коммит | Что в нём | `mcp-registry` |
|---|---|---|---|
| #412 | `0718a0a` (10-22) | `server.json` 0.4.1 → 0.4.2 (task_190) | **success** 07:58Z → 0.4.2 в реестре |
| #420 | `9364d8e` (10-25 15:25Z) | `server.json` 0.4.2 → 0.5.0 (task_199, `8a33e1d`) | **skipped**: упал `test` (audit-gate, critical `next`) |
| #421 | `2ea5866` (10-25 15:38Z) | фикс audit-gate (task_208), `server.json` не менялся | **нет в пайплайне** |
| #422–#425 | … `a495025` | `server.json` не менялся | **нет в пайплайне** |

## Корень

`.gitlab-ci.yml:467–480`:

```yaml
rules:
  - if: '$CI_COMMIT_BRANCH == "master"'
    changes:
      paths: [insight/server.json, insight/registry-publish.sh, public/.well-known/mcp-registry-auth, .gitlab-ci.yml]
```

Для пайплайна ветки `changes:` сравнивает с **предыдущим пушем**, а не с последним опубликованным состоянием. Бамп версии
и публикация живут в одном пайплайне. Если он не дошёл до `deploy` (красный `test`, отмена), следующий пуш изменения
`server.json` уже не содержит, и джоба не создаётся. Повторить её нечем: правило больше не сработает, пока кто-нибудь
снова не тронет `server.json`. Сам `registry-publish.sh` к повтору готов: `:39–43` смотрят версию в реестре и чисто
выходят, если она уже есть.

## Что сделать

1. **Убрать `changes:` у `mcp-registry`.** Пусть джоба идёт после каждого успешного `deploy` на `master`. Скрипт
   идемпотентен: если версия уже опубликована — один `GET` и `exit 0` («already published — nothing to do»). Цена —
   один `docker run node:24-alpine` с `apk add curl` на деплой, секунды. `changes: compare_to:` не подходит: сравнивать
   надо с реестром, а не с git.
2. Опубликовать 0.5.0: после п.1 это сделает первый же пайплайн `master` (хватит пустого коммита или «Run pipeline»).
3. В `insight/README.md` (раздел о реестре) одной строкой: публикация идёт на каждом деплое и пропускается, если версия
   уже есть, — чтобы следующий читатель не вернул `changes:` «для экономии».

## Как проверить

1. `git show origin/master:.gitlab-ci.yml | awk '/^mcp-registry:/,/^pages:/'` — в `rules` нет `changes:`.
2. В ближайшем пайплайне `master` есть `mcp-registry` `success`, в логе `published is.envelop.unisafe/insight@0.5.0`
   либо `already published — nothing to do`.
3. `curl -s "https://registry.modelcontextprotocol.io/v0/servers?search=unisafe" | jq -r '.servers[] | select(._meta."io.modelcontextprotocol.registry/official".isLatest) | .server.version'`
   = `jq -r .version insight/package.json` на `origin/master` = `serverInfo.version` прода.
4. Следующий пайплайн без изменений в `insight/` тоже содержит `mcp-registry` и проходит веткой «nothing to do».

## Что сделано (26.10)

Сверено с `origin/master` `4c745f8` — подтверждено: у `mcp-registry` `changes:` по `server.json`/скрипту/ключу/CI.

- `.gitlab-ci.yml`: у `mcp-registry` правило теперь то же, что у `deploy` (`changes: paths: *ci_paths`) — джоба идёт
  после каждого деплоя `master`. Совсем без `changes:` нельзя: `needs: [deploy]` требует, чтобы `deploy` был в
  пайплайне, а на коммите только с `docs/`/`tasks/` его нет. Комментарий в самом CI объясняет, почему `changes:` по
  `server.json` не возвращать (`insight/README.md` нет — объяснение там, где его увидит правящий правило).
- Тем же релизом insight поднят до 0.5.1 (task_196), так что первый пайплайн `master` после мержа опубликует 0.5.1 —
  реестр догонит прод без ручного перезапуска. 0.5.0 в реестре так и не появится: «latest» станет 0.5.1.
