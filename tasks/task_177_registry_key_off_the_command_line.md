# task_177 — джоба `mcp-registry`: убрать `MCP_REGISTRY_KEY` из командной строки и ротировать ключ

**Статус:** done 2026-10-19 (код: пункты 1, 2, 4). Пункт 3 — ротация ключа — у `envelop-devops`, идёт отдельно.
**Ветка:** `task/177-registry-key-off-the-command-line`.

**Источник:** находка дежурного `qa-workspace/quality/findings/2026-10-19-registry-key-in-the-shared-runner-process-list.md`
(weekly 2026-10-19, S3, домен D). **Код:** `.gitlab-ci.yml` (джоба `mcp-registry`), `insight/registry-publish.sh` (task_173).

## Симптом

Приватный ключ, которым мы подписываем пространство имён `is.envelop.unisafe/*` в официальном MCP Registry, на время
джобы `mcp-registry` виден в списке процессов CI-бокса `159.69.112.90`. Там работают девять раннеров (`envshell-ha` —
shell-executor), синтетика и zabbix. Ключ читается из `ps -eo args` или `/proc/<pid>/cmdline` любым локальным
пользователем, включая джобы других проектов на тех же раннерах.

## Доказательство

`origin/master` `0878a90`:

```bash
$ sed -n '412,417p' .gitlab-ci.yml
    - >
      docker run --rm
      -e MCP_REGISTRY_KEY="$MCP_REGISTRY_KEY"            # ← значение раскрывается shell'ом раннера в argv docker
      -v "$CI_PROJECT_DIR":/app:ro -w /app
      node:24.21.0-alpine
      sh -c "apk add --no-cache curl >/dev/null && sh insight/registry-publish.sh"
$ grep -n 'private-key' insight/registry-publish.sh
58:"$tmp/mcp-publisher" login http --domain "$DOMAIN" --private-key "$MCP_REGISTRY_KEY"   # ← и ещё раз в argv процесса в контейнере
```

Процессы контейнера — это процессы хоста, поэтому второй argv виден так же, как первый. Правило против этого уже
записано в том же `.gitlab-ci.yml:231–233` (джоба `visual`): «Passed by NAME, not as `-e VAR="$VAR"` … it never appears
in an expanded command line».

Джоба запускалась 4 раза: #387, #388, #389 (`failed`) и #390 (`success`), все 2026-10-14. Значит, ключ был в argv
четыре раза.

Не течёт (проверено): в лог джобы — нет (GitLab печатает скрипт без подстановки, переменная маскирована), артефактов
у джобы нет, `HOME` уходит в `mktemp`-каталог и удаляется по `trap`.

## Корень

Джоба написана так. `mcp-publisher login http` в скрипте получает ключ флагом `--private-key`.

## Что делать

1. `.gitlab-ci.yml:414`: `-e MCP_REGISTRY_KEY` — **по имени**, без `="$…"`. Docker возьмёт значение из окружения
   раннера, как в джобе `visual`.
2. `insight/registry-publish.sh:58`: передать ключ `mcp-publisher` не через argv. Порядок проверки:
   * `"$tmp/mcp-publisher" login http --help` той версии, что пиннится в `PUBLISHER_VERSION`: есть ли чтение ключа
     из stdin, файла или переменной окружения. Если есть — использовать (файл класть в `"$tmp"` с `umask 077`, он уже
     удаляется по `trap`);
   * если CLI умеет **только** флаг — не изобретать на месте. Выбор (подпись challenge самостоятельно через `openssl`
     с телом из файла и `curl -d @file`, другая версия CLI, другой метод логина) — через субагент `stack-advisor`
     с этой задачей на входе.
3. **Ротировать ключ** после выкладки: сгенерировать новую пару, обновить `public/.well-known/mcp-registry-auth` и
   CI-переменную `MCP_REGISTRY_KEY` (masked + protected). Переменная — через `envelop-devops`: запись CI-переменных из
   основного цикла блокируется классификатором.
4. Попутно, по желанию (S4, `qa-workspace/quality/hygiene.md` п.41.5): проверять `sha256` скачанного
   `mcp-publisher_linux_amd64.tar.gz` (`:52–53`) против хеша, записанного рядом с `PUBLISHER_VERSION`. Сейчас бинарю без
   проверки целостности передаётся приватный ключ.

## Как проверить

1. `grep -nE 'MCP_REGISTRY_KEY="?\$' .gitlab-ci.yml` → пусто; `grep -n -- '--private-key "\$' insight/registry-publish.sh` → пусто.
2. Через `envelop-devops`: запустить джобу вручную с временным `sleep 30` перед логином и во время сна на боксе
   выполнить `ps -eo args | grep -c '<первые 8 символов нового ключа>'` → `0` (сам ключ в вывод не печатать).
3. Джоба `mcp-registry` зелёная, `https://registry.modelcontextprotocol.io/v0/servers?search=unisafe` → запись
   `is.envelop.unisafe/insight`, `status: active`, версия = `insight/package.json`.
4. Старый ключ больше не принимается: публикация с ним отвергается (или `mcp-registry-auth` содержит только новый
   публичный ключ).

## Что сделано (2026-10-19)

* `.gitlab-ci.yml`, `mcp-registry`: `-e MCP_REGISTRY_KEY` — по имени, без значения.
* `mcp-publisher` v1.8.1 (это и последний релиз, и `main`) принимает in-process ключ **только** флагом
  `--private-key`; stdin/env/файла нет, альтернативы — облачные KMS-подписанты. По совету `stack-advisor`
  (вариант A из четырёх: Node inline vs openssl+файл vs KMS vs форк CLI) логин делает новый
  `insight/registry-login.mjs` без зависимостей: читает seed из `process.env`, подписывает RFC 3339 UTC timestamp
  ed25519 (seed → PKCS#8 DER), `POST /v0/auth/http`, пишет `$HOME/.config/mcp-publisher/token.json` (0700/0600,
  формат как у `login`, `$HOME` — тот же mktemp-каталог под `trap`). `validate` и `publish` остались у CLI.
  До сети скрипт сверяет публичную половину с `public/.well-known/mcp-registry-auth` — после ротации
  несовпадение переменной и файла упадёт с понятным сообщением, а не 401. Окно реестра на timestamp — ±15 с.
* `registry-publish.sh`: архив CLI проверяется по `PUBLISHER_SHA256` (= `registry_1.8.1_checksums.txt` релиза)
  до распаковки (п. 4, hygiene 41.5).
* Проверено без боевого прогона: подпись — по вектору RFC 8032 №1; весь `registry-login.mjs` — против
  локального фейкового `/v0/auth/http`, проверяющего подпись (200, `token.json` 0600 в каталоге 0700);
  проверка sha256 и `tar` — в `node:24.21.0-alpine` (верный хеш проходит, неверный ловится); `glab ci lint`,
  `npm run lint`. Живая проверка (п. 1–4 «Как проверить») — после ротации, через `envelop-devops`.
