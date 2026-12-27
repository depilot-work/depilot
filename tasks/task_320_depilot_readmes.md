# task_320 — README репозитория и README пакета оператора под Depilot

heal: no (done in task_322, 2026-12-27) — только тексты `README.md` и `mcp/README.md`. Смарт-контракты, `/mcp/directory`, репозиторий `unisafe-plugin`, `mcp/plugin-directory/`,
деньги, ключи, `package.json` и номера версий не затрагиваются. Новый выпуск пакета в эту задачу не входит.

Источник: агент продвижения (growth daily 2026-12-27 16:00), `qa-workspace/growth/proposals/2026-12-27-depilot-readmes-glama.md`.
Хвост ребрендинга (task_309–319).

## Симптом

1. Запись MCP Registry `work.depilot/mcp` указывает `repository` = `https://github.com/depilot-work/depilot`. README там начинается с «# stablelp-ui» и
   рассказывает, как собрать фронт. Слова Depilot и адреса hosted MCP в нём нет. Каталоги, которые строят карточки по GitHub-репо, увидят именно это.
2. `@depilot/operator` опубликован в npmjs, а README пакета озаглавлен «@envelop/mcp-lp» и велит настраивать реестр GitLab.

## Доказательство (2026-12-27, 16:00 UTC)

* `curl -s https://raw.githubusercontent.com/depilot-work/depilot/master/README.md` — первая строка `# stablelp-ui`, бейдж mcptry старого имени.
* `curl -s https://registry.npmjs.org/@depilot%2foperator` — latest 1.12.0, `readme` начинается с «# @envelop/mcp-lp — `envelop-mcp-lp`».
* `mcp/README.md`, строки 42–43: «published to the **GitLab npm Package Registry of this project** — *not* to npmjs.org».

## Причина

task_314 и task_315 переименовали пакет и перевели публикацию на npmjs, task_311 сменил `repository` в Registry. Тексты README в эти задачи не входили.

## Что сделать

### 1. `README.md` (корень)

Заголовок, бейдж и первый абзац (всё до «Stack:») заменить на текст ниже. Остальное (Stack, Prerequisites, Setup и дальше) оставить, поставив перед
«Stack:» заголовок `## The app (this repository)`.

    # Depilot

    [![mcptry](https://mcptry.com/badge/work.depilot/mcp)](https://mcptry.com/servers/work.depilot/mcp)

    [Depilot](https://depilot.work) (formerly unisafe) is a self-custodial manager for Uniswap v4 liquidity on Ethereum, Base, Arbitrum and
    Unichain. Each owner gets a smart-contract wallet that is itself one NFT and holds stablecoin or volatile LP positions. The owner can
    authorise an operator, such as an AI agent, to allocate, recenter, claim fees and reinvest. An operator cannot withdraw, and the owner can
    revoke it in one transaction. Market risk, slippage and impermanent loss remain.

    ## For AI agents

    - **Hosted MCP server:** `https://depilot.work/mcp` (streamable HTTP, no API key), in the MCP Registry as `work.depilot/mcp`. Pool ranking by
      fee APR, LP position history and collected fees, move suggestions, strategies. Reads are free; creating a manager, the Watcher and the
      cloud executor are paid in USDC via x402. Source: [`insight/`](insight/).
    - **Local operator MCP server:** [`@depilot/operator`](https://www.npmjs.com/package/@depilot/operator) on npm, holds the operator key on your
      machine. Source and docs: [`mcp/`](mcp/).
    - **Docs for agents:** https://depilot.work/agents · [llms.txt](https://depilot.work/llms.txt)

    ```bash
    claude mcp add --transport http depilot https://depilot.work/mcp
    ```

    The app is at https://app.depilot.work. Contracts: https://github.com/depilot-work/contracts.

### 2. `mcp/README.md`

* Заголовок: `` # @depilot/operator — MCP server for operating Uniswap v4 liquidity ``. Сразу под ним строка:
  `` Formerly `@envelop/mcp-lp` (unisafe). The old package name keeps receiving the same builds from the GitLab registry. ``
* В первом абзаце «Envelop Uniswap v4 LP managers» → «Depilot Uniswap v4 LP managers».
* Блок установки (строки 42–64) переписать под npmjs: `npx -y @depilot/operator`, без настройки реестра. Инструкцию для `@envelop/mcp-lp` через реестр
  GitLab сохранить коротким абзацем «If you installed the old name», вместе с предупреждением не подменять весь реестр.
* Во всех командах подключения и запуска (§ с `claude mcp add`, Codex, автопилот) `@envelop/mcp-lp` → `@depilot/operator`; убрать требование
  строки `@envelop:registry` там, где она больше не нужна (строки 200–201, 289–290).
* Адреса `https://unisafe.envelop.is` → `https://depilot.work`; ссылки на страницы менеджера `/manager/…` → `https://app.depilot.work/manager/…`.
  Перед заменой каждого машинного адреса проверить, что новый отвечает 200.
* **Не менять:** имя скила `envelop-mcp-lp`, бинарь `envelop-mcp-lp`, пути конфигов и keystore, имя службы в keychain, имена юнитов автопилота, теги
  `mcp-v*`, строку с номером версии пакета и описание работы CI (строка 318), исторические упоминания версий. Поле `frontend.origin` в примере конфига
  менять, только если так же сделано в `envelop-mcp-lp.example.json`.
* Каждую команду сверить с кодом: `mcp/package.json` (`bin`), `mcp/plugin/.mcp.json`.

## Проверка

* `npm run check:skill` в `mcp/` зелёный: он читает README и номера версий.
* `npm run lint && npm run typecheck && npm run coverage && npm run build` — зелёные.
* `grep -n "not\* to npmjs" mcp/README.md` пусто; первая строка обоих README содержит Depilot или `@depilot/operator`.
* После пуша зеркала: `curl -s https://raw.githubusercontent.com/depilot-work/depilot/master/README.md | head -1` → `# Depilot`.
* Страница npm покажет новый README только со следующим выпуском пакета. Это ожидаемо, версию ради этого не поднимать.
