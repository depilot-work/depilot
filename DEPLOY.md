# Deploy — unisafe.envelop.is

Production deploy of `stablelp-ui` ("unisafe") to the Hetzner production host, served behind
the shared host **Traefik** (repo `ai-devops/hetzner-api-server`).

## How it works

- **`Dockerfile`** — multi-stage Next.js **standalone** production image (non-root, `node:24.21.0-alpine`,
  listens on `:3000`).
- **`docker-compose.yaml`** — runs the container (`unisafe_prod`) on the external Docker network
  **`hostenv_oracle`** with Traefik labels routing `Host(unisafe.envelop.is)` → port 3000 over
  `websecure` (443), TLS via certresolver `leresolver` (ACME **DNS-01 / Cloudflare**).
- **`.gitlab-ci.yml`** — on push to **`master`**: `test` and then `build` run on the shared CI box
  (runner tag **`envbuilder`**); `build` builds both images and pushes them to this project's registry
  as `registry.gitlab.com/envelop/protocol-v2/stablelp-ui/{unisafe,lp-insight}:<short sha>`. Then the
  **`envshell-ha`** runner (shell executor on the production host) rsyncs the repo to
  `/home/devops/unisafe`, writes `.env` (with `UNISAFE_IMAGE`) and `insight/.env` (with
  `LP_INSIGHT_IMAGE`), and runs `docker compose pull && docker compose up -d --no-build`.
  **Nothing is compiled on the production host** (task_194).

## One-time setup

### 1. GitLab CI/CD variables
Project → **Settings → CI/CD → Variables** (mark **Masked**; **Protected** if `master` is protected):

| Variable | Scope | Notes |
| --- | --- | --- |
| `THEGRAPH_API_KEY` | runtime | The Graph key — **server-only** (used by `/api/pools` and `/api/pool`); not in the client bundle |
| `NEXT_PUBLIC_DEFAULT_CHAIN_ID` | build | optional, default **130** (Unichain mainnet) |
| `NEXT_PUBLIC_GTM_ID` | build | optional; Google Tag Manager container id (`GTM-…`), baked into the client bundle. Blank = analytics off |
| `UNICHAIN_RPC_URL` | runtime | server-side, used by `/api/rpc/130` |
| `MAINNET_RPC_URL` | runtime | `/api/rpc/1` |
| `ARBITRUM_RPC_URL` | runtime | `/api/rpc/42161` |
| `ARBITRUM_RPC_URL_FALLBACK` | runtime | optional (task_176): a second Arbitrum upstream (another provider or key) that `/api/rpc/42161` and the `rpc:42161` probe switch to only when the primary answers HTTP 429. Blank = no fallback. Any chain takes `<VAR>_FALLBACK` the same way; only this one is written into `.env` by the deploy job |
| `ANTHROPIC_API_KEY` | runtime | optional (task_243): the landing wizard's free-text answers with Claude Haiku 5.5. Since task_252 the LLM is chosen in the host's `llm.env` (section 5), which wins over this. Blank + no `llm.env` = the wizard works on its option chips only. Masked + Protected; set a spend limit on the key in the Anthropic Console |
| `OPENAI_APPS_CHALLENGE` | runtime | optional (task_284): the domain-proof token the OpenAI plugin portal hands out; served as text at `/.well-known/openai-apps-challenge`. Blank = that path is a 404. Not a secret by nature (it is served publicly), but set it Masked like the rest |
| `BASE_RPC_URL` | runtime | `/api/rpc/8453` |
| `UNICHAIN_SEPOLIA_RPC_URL` | runtime | `/api/rpc/1301` |

Only the chains with RPC set will work; at minimum set `UNICHAIN_RPC_URL` (where StableLP is deployed).

### 2. Runner
The project must have access to the **`envshell-ha`** runner (shared with the other envelop apps).

### 3. DNS + Cloudflare
- `A` record **unisafe.envelop.is → the origin host**, **proxied** (orange cloud). ✅ (already created)
  The origin address is deliberately not written down here — see the note at the top of `.gitlab-ci.yml`.
- Cloudflare **SSL/TLS → Overview → Full (strict)** (Traefik presents a real Let's Encrypt cert
  obtained via DNS-01, so this works behind the proxy).
- The Traefik `CF_DNS_API_TOKEN` already covers the `envelop.is` zone, so the cert for the new
  subdomain issues automatically on first request.
- **Security → WAF → Rate limiting rules**: `unisafe lp-insight /mcp + /v2: 60 req/60s per IP, block 60s`
  (id `6e07e75d4ef24ecd8cdcd4489c71055e`, created 2026-10-14). Expression
  `(http.host eq "unisafe.envelop.is" and (starts_with(http.request.uri.path, "/mcp") or starts_with(http.request.uri.path, "/v2")))`,
  characteristics IP + colo, 60 requests / 60 s, action block for 60 s. The hosted MCP server is
  public and keyless, so this is its only abuse guard; site pages, `/healthz*` and `/api/*` are not
  covered. The zone is on Pro: two rate-limit slots, the other one is the unrelated `Not more then 20k`
  — don't touch it. Pro has no `ip.src` in the expression, so nothing can be exempted by IP: the app
  reaches insight over the Docker network (`INSIGHT_URL=http://lp_insight_prod:8787` in the deploy
  `.env`), never through Cloudflare — keep it that way or the position history shares this limit.
  Counting is approximate at the edge (a burst may pass a few dozen requests over the limit). Check:
  ~150 parallel POSTs to `/mcp` give `429` with `server: cloudflare` and `retry-after: 60`; 200 again
  after ~75 s. Rollback: PATCH `{"enabled":false}` on the rule (ruleset phase
  `http_ratelimit` of the `envelop.is` zone) — needs a token with Zone → WAF → Edit.

### 4. Релейер — `lp_relayer_prod` (task_249, этап 2)

Создаёт менеджеры за USDC для сторонних агентов: агент платит x402 (газ + 50 %, не меньше $0.10), релейер
своим ключом отправляет `createManagerNondeterministic`. Третий entrypoint образа lp-insight
(`node relayer.mjs`), сервис `lp-relayer` в `insight/docker-compose.yaml`. **Единственный контейнер с
ключом.** Без Traefik и портов: сеть `relayer_internal` (`internal: true`, к ней подключены только
lp-insight и lp-monitor) + `relayer_egress` (выход к RPC и фасилитатору). `read_only`, `cap_drop: ALL`,
`no-new-privileges`, uid 1001, core dump 0.

**Ключ** генерирует сам процесс при первом старте в том `relayer_keys` (`/keys/relayer.key`, 0600); в лог
пишется только адрес. Ни в env, ни в образе, ни в CI ключа нет, бэкапа нет намеренно.

> ⚠️ **Никогда `docker compose down -v` и `docker volume prune` для проекта `insight`.** Потеря тома
> `relayer_keys` = потеря ETH релейера на всех сетях **и смена адреса**, опубликованного в подвале сайта.
> Том `relayer_data` — котировки, операции, использованные авторизации, in-flight транзакции.

**`/home/devops/hostenv/relayer.env`** (0640, создаёт envelop-devops **до** первого деплоя с релейером —
без него контейнер стартует без RPC, и через 15 минут WatchDog получит «релейер не видит сеть»):

| Переменная | Обязательна | Что |
| --- | --- | --- |
| `BASE_RPC_URL` | да | RPC Base (8453) — исполнение и проверка оплаты на Base |
| `ARBITRUM_RPC_URL` | да | RPC Arbitrum (42161) |
| `UNICHAIN_RPC_URL` | да | RPC Unichain (130) |
| `CDP_API_KEY_ID` | да | ключ CDP для x402-фасилитатора (тот же вид, что у Сторожа в `monitor.env`) |
| `CDP_API_KEY_SECRET` | да | его секрет (PEM EC или base64 Ed25519) |
| `RELAYER_PAY_TO` | да | куда идёт USDC за создания (казна). **Не адрес релейера** — при совпадении оплата выключается |
| `RELAYER_RPC_URL_<chainId>` | нет | свой RPC релейера поверх общего (как `MONITOR_RPC_URL_*`) |
| `RELAYER_X402_NETWORKS` | нет | сети оплаты, по умолчанию `eip155:8453,eip155:42161` |
| `RELAYER_MIN_USDC` / `RELAYER_MARKUP` | нет | минимум цены (0.10) и наценка (1.5) |
| `RELAYER_QUOTE_TTL_SEC` | нет | срок котировки, 120 |
| `RELAYER_RESERVE_CREATIONS` | нет | запас в созданиях, ниже которого котировка отказывает, 1 |
| `RELAYER_MAX_PER_HOUR` / `RELAYER_MAX_PER_OWNER_DAY` / `RELAYER_MAX_PER_PAYER_DAY` | нет | 20 / 5 / 10 |
| `RELAYER_DAILY_GAS_ETH` | нет | газовый бюджет сети на скользящие сутки, 0.01 ETH |
| `RELAYER_BREAKER_REVERTS` / `RELAYER_PAUSE_SEC` | нет | 3 revert подряд → пауза сети на 6 ч |
| `RELAYER_MAX_FEE_GWEI_<chainId>` | нет | потолок maxFeePerGas, по умолчанию 2 gwei |
| `EXECUTOR_ENABLED` | нет | `1` — включить облачного Исполнителя (task_273); иначе он выключен |
| `MAINNET_RPC_URL` | для Исполнителя | RPC Ethereum (1): Исполнитель работает и там (создания — нет) |
| `EXECUTOR_LLM_CALLS_PER_DAY` | нет | судья: 24 вызова модели в сутки на менеджер |
| `EXECUTOR_INTERVAL_MIN` | нет | интервал прохода, 10 мин (не меньше 2) |
| `EXECUTOR_MARKUP` | нет | наценка на газ операции, 1.5 |
| `EXECUTOR_MIN_TOPUP_USDC` / `EXECUTOR_MAX_TOPUP_USDC` | нет | 2 / 200 |
| `EXECUTOR_MAX_FEE_GWEI_<chainId>` | нет | потолок maxFeePerGas операций: 60 gwei на Ethereum, 2 на L2 |

Без `RELAYER_PAY_TO` или CDP-ключа релейер отдаёт `/status` и котировки, но создания отклоняет (503,
ничего не списано). Telegram-токена у релейера нет: алерты (запас < 5 созданий, пауза, недоступна сеть,
релейер не отвечает) шлёт lp-monitor в Envelop-WatchDog.

**Адрес и пополнение:** `docker exec lp_relayer_prod node relayer.mjs address`, либо `GET
https://unisafe.envelop.is/v2/relayer`. Пополнять ETH на Base/Arbitrum/Unichain вручную через очередь
devops; USDC с `RELAYER_PAY_TO` в ETH менять тоже вручную.

**Судья Исполнителя** — та же цепочка, что у чата сайта: Claude Haiku по `ANTHROPIC_API_KEY` (CI-джоба deploy
дописывает его в `insight/.env`, 0600, compose отдаёт только lp-relayer; `LLM_PRIMARY=anthropic`), затем провайдер
из `llm.env` (Kimi) — compose подключает `llm.env` к lp-relayer как второй `env_file`. Ни одного ключа нет —
только правила стратегии. В логе: `cloud executor ON: … judge claude-haiku-5-5 …`.

**Облачный Исполнитель** (task_273): состояние — `/data/executor-state.json` (мандаты, кредит пользователей) и
`/data/executor/` (журнал движка, стратегии) в volume `relayer_data` — его тоже никогда не удалять. Газ операций
на Ethereum платит тот же адрес: пополнять и сеть 1.

**Ротация ключа** (только CLI): ключ релейера — оператор всех менеджеров Исполнителя, поэтому `rotate` при активных
мандатах отказывает (каждому владельцу пришлось бы разрешать новый адрес); `rotate --force` — только осознанно.
`docker exec lp_relayer_prod node relayer.mjs rotate` — блокирует новые
создания, ждёт пустой in-flight, делает новый ключ, переводит остаток ETH на всех сетях, старый файл
переименовывает в `retired-<время>-<адрес>.key` (не удаляет); сервис сам перезапускается на новом ключе.
Остановленную на полпути ротацию запускать повторно — новый ключ тот же. После ротации адрес в подвале
меняется.

**Пауза (circuit breaker)** снимается сама через `RELAYER_PAUSE_SEC` или раньше:
`docker exec lp_relayer_prod node relayer.mjs unpause <chainId>`.

**Возвраты:** операция, оплаченная, но не создавшая менеджер (`status: failed`, `refund`), возвращается
вручную — `quoteId`, плательщик и ссылка на settle лежат в `relayer_data` (`relayer-state.json`, `ops`) и в
логе (`FAILED … refund by hand`).

**Синтетика:** `https://unisafe.envelop.is/healthz/relayer` (lp-monitor пересылает `/healthz` релейера —
200, пока снимок статуса свежее трёх интервалов).

### 5. LLM мастера «Подобрать стратегию» — `/home/devops/hostenv/llm.env` (task_252)

Свободный ответ в мастере на главной (`POST /api/start/interpret`) понимает языковая модель любого вендора.
Вендор, модель и ключ лежат в файле на хосте, вне CI-переменных (как `insight.env`). Compose подключает его
с `required: false`: нет файла или ключа — мастер работает на кнопках. Файл читается после `.env` и важнее его.

```bash
# на prod-web, от devops
umask 027
cat > /home/devops/hostenv/llm.env <<'EOF'
LLM_PROVIDER=kimi
LLM_API_KEY=<ключ из platform.kimi.ai → API Keys>
# необязательно (значения по умолчанию для kimi):
# LLM_MODEL=kimi-k3.1-pro
# LLM_BASE_URL=https://api.moonshot.ai/v1
# LLM_TIMEOUT_MS=10000          # не больше 15000
# LLM_MAX_OUTPUT_TOKENS=3000    # K3 думает всегда, мысли расходуют этот бюджет
# LLM_EFFORT=low                # low | medium | high
EOF
chmod 0640 /home/devops/hostenv/llm.env      # devops:devops — gitlab-runner в группе devops
cd /home/devops/unisafe && docker compose up -d --no-build   # или следующий деплой
docker logs unisafe_prod 2>&1 | grep '\[llm\]'             # «[llm] kimi kimi-k3.1-pro timeout=10000ms», затем строка на вызов: модель, ok/timeout/http_429, мс
```

| `LLM_PROVIDER` | По умолчанию | Ключ |
|---|---|---|
| `anthropic` (по умолчанию) | `claude-haiku-5-5`, 1.5 с | `LLM_API_KEY`, иначе `ANTHROPIC_API_KEY` из CI |
| `kimi` | `kimi-k3.1-pro`, `https://api.moonshot.ai/v1`, 10 с | только `LLM_API_KEY` |
| `openai-compatible` | `LLM_MODEL` и `LLM_BASE_URL` обязательны (DeepSeek, OpenAI, OpenRouter…), 10 с | только `LLM_API_KEY` |

**Цепочка (task_258).** CI пишет в `.env` `LLM_PRIMARY=anthropic`: первым отвечает Claude Haiku с
`ANTHROPIC_API_KEY` из CI (в чате не дольше 8 с), а провайдер из `llm.env` (Kimi) — только когда Claude не
ответил (ошибка, таймаут, 429). Нет `ANTHROPIC_API_KEY` — цепочка из одного Kimi. Стартовая строка лога:
`[llm] anthropic claude-haiku-5-5 timeout=1500ms → kimi kimi-k3.1-pro timeout=10000ms`; дальше строка на вызов.
Отключить Claude: убрать `LLM_PRIMARY` из `.gitlab-ci.yml`.

Ключ Anthropic другому вендору не уходит никогда. При неверном конфиге в логе появляется одна строка
`[llm] off: <причина>` (без значений), и мастер работает на кнопках. Расход ограничивают лимит в консоли
вендора и `START_INTERPRET_DAILY_CAP` (по умолчанию 3000 вызовов в сутки на весь сайт). Откат: `rm llm.env`
и `docker compose up -d --no-build`.

## Deploy

Push to `master` → the pipeline runs `test`, then the `deploy` job. Deploy is gated on `master`
**and** a change to a build-relevant path (the `.ci_paths` allowlist in `.gitlab-ci.yml` — docs and
screenshots alone don't redeploy). To roll back, see [Rollback](#rollback).

## Rollback

Every master pipeline pushes `unisafe:<short sha>` and `lp-insight:<short sha>` to the project
registry (task_194), and `deploy` only pulls the tag of its own commit. So rolling back is an
**image swap**, not a rebuild — as long as that sha's images are still in the registry. Three ways:

### 0. Instant, on the host — repoint the tag
```bash
cd /home/devops/unisafe
sed -i 's|^UNISAFE_IMAGE=.*|UNISAFE_IMAGE=registry.gitlab.com/envelop/protocol-v2/stablelp-ui/unisafe:<good-sha>|' .env
docker compose pull && docker compose up -d --no-build
# lp-insight the same way, in insight/.env, then: docker compose -f insight/docker-compose.yaml pull && … up -d --no-build
```
The next master deploy overwrites both files, so follow up with path 2.

### 1. Fast / emergency — re-run the last good commit's deploy job
Re-runs only that pipeline's `deploy`, which pulls that commit's images — about a minute plus the
runner pickup, no rebuild. Without touching git. `master` stays ahead of what's live, so treat
it as a stopgap and follow up with a revert (path 2).

```bash
glab ci list                                   # find the master pipeline of the last good commit → <pid>
glab api "projects/:id/pipelines/<pid>/jobs" --jq '.[]|select(.name=="deploy")|.id'
glab api --method POST "projects/:id/jobs/<job_id>/retry"
```
(or in the UI: that pipeline → the `deploy` job → **Retry**). This is also how you force a redeploy
when no build-relevant file changed — a normal `master` push touching only docs/screenshots is
filtered out by `.ci_paths`.

### 2. Durable / recommended — `git revert` on `master`
Brings `master`'s tree back to the good state so HEAD and the live site agree; no history rewrite.

```bash
git revert <bad-sha>                                     # a normal commit
git revert -m 1 <merge-sha>                              # an MR merge commit
git revert --no-commit <good-sha>..HEAD && git commit    # undo everything after <good-sha>
```
Land it on `master` the usual way; the revert touches `src/**`, so `test` runs and `deploy` rebuilds
from the reverted state. **Never** `git reset --hard` + force-push `master`.

### Notes
- Paths 0 and 1 are image swaps; path 2 is a normal pipeline (test → build → deploy).
- **CI variables are not in git.** If the bad change was a CI/CD variable, revert it under
  **Settings → CI/CD → Variables** too. `NEXT_PUBLIC_*` are build-time (baked into the bundle);
  `*_RPC_URL` are runtime.
- Deploying an **arbitrary old SHA** can't be done via "Run pipeline on a branch/tag" (deploy is
  `master`-only) — use path 1 (retry that commit's pipeline) or path 2 (revert `master` to it).
- On the host, a bare `docker compose up -d` only **restarts the image named in `.env`** — it does
  **not** roll back by itself. Change the tag first (path 0).

## Verify / debug (on the host)

```bash
docker ps --filter name=unisafe_prod
docker logs --tail 100 unisafe_prod
docker inspect unisafe_prod --format '{{json .NetworkSettings.Networks}}' | tr ',' '\n'   # must be on hostenv_oracle
docker logs --tail 200 traefik | grep -i unisafe
curl -I https://unisafe.envelop.is
```

Routing checklist: container running & on `hostenv_oracle` → `traefik.enable=true` →
router rule/entrypoint/certresolver labels → `loadbalancer.server.port=3000` → Traefik logs show the
`unisafe` router/service.
