# task_260 — аудит формулировок: FAQ и сайт, скилл, описания MCP против кода

**Запрос владельца (14.11).** Ревизия FAQ на соответствие актуальным фичам; всё ли отражено в скилле; точность
формулировок на фронте, в скилле и в MCP против того, что сервис реально делает.

**Как проверяли.** Три независимых прохода, только чтение, каждое утверждение — против кода: stablelp-ui
`03f45c6` (фронт, `mcp/` = mcp-lp 1.8.0, `insight/` = 0.8.0), uniswap-smart-wallet v2.2.0. Ключевые пункты
перепроверены вручную (reinvest под `_requireAuthorized`, `MAX_POOLS = 32`, `setFeed` — `onlyOwner` оракула,
тег `mcp-v1.8.0` несёт скилл 4.7.0, «no relayer yet» в `insight/agent/tools.ts`).

**Подтверждено, менять не надо:** сети 1/130/42161/8453 (+1301 тестнет), Stable и Volatile везде; 10% только с
реализованных комиссий (`PROTOCOL_FEE_BPS = 1000`), за создание протокол не берёт; вывод только владелец;
у Stable один диапазон на пул; recenter/move только Volatile, reinvest только Stable; задеплоенные продукты —
только пулы без хуков (OpenVolatile 3002 не задеплоен); оракул fail-closed; все 28 локальных и 23 облачных
инструмента описаны в `references/tools.md`; все 34 policy reason есть в `errors.md`; версии npm/сайт/Registry
согласованы (кроме скилла, см. B1); команды и URL на /agents живые.

## A. Сайт и FAQ (`src/content/landing.ts` = L, `src/app/(marketing)/page.tsx` = P, `agents/page.tsx` = AG)

| # | Где | Что не так | Правка |
|---|---|---|---|
| A1 | L:9, P:91, ManagerTypes.tsx:22, L:17, HowItWorks.tsx:47, opengraph-image.tsx:48, manager/[..]/layout.tsx:38 и его opengraph-image:102 | **Неверно**: «auto-compounding», «compounds on its own». `reinvest` — явный вызов владельца/оператора (StableLPManager.sol:283), автоматики нет | «Reinvest puts earned fees back into the position in one transaction — you, or an agent you authorise, run it»; «earn fees you can compound» |
| A2 | L:53 (APR в NFT) + product.md:99 | **Устарело**: с v2.2 карточка NFT без APR и без «$1 за токен» — Liquidity + Unclaimed fees (net 10%), unpriced помечается (WalletPositionDescriptor.sol:24-34) | Переписать; старые менеджеры — `setPositionDescriptor` |
| A3 | L:49 (сколько заработал) | **Устарело**: «фикс будет on-chain позже» — вышел в v2.1.0, `FeesCollected` на всех 5 путях | «≥» только у менеджеров до v2.1 |
| A4 | AgentTrustBoundary.tsx:40-45,100; L:57 | **Неполно**: нет move; не сказано, что recenter/move только Volatile | «allocate · recenter · move · claim · reinvest» с пометками |
| A5 | L:57, L:65, L:69, P:157, AG:173 | **Не хватает**: одна операция оператора на транзакцию (`OperatorOpsPerTx`); передача NFT снимает всех операторов (SingletonNFTOwned.sol:159-170) | Добавить |
| A6 | L:65, P:143, AG:81, AG:213 | **Вводит в заблуждение по риску**: «nothing it says can move money». Вывести нельзя, но операция оператора может стоить ограниченное проскальзывание в пределах допусков оракула, и оператор может держать капитал без дела | Честная строка про ограниченную потерю |
| A7 | L:13,17,21, ManagerTypes:31 | **Не хватает**: набор пулов фиксируется при создании (до 32), добавить нельзя | Добавить |
| A8 | AG:181-183 | **Неверно (тезис о безопасности)**: «the half that holds the key makes no outbound call except to the chain». `get_brief`/`list_candidates`/`execute_candidate` читают цены/историю из insight по HTTP (engine.observe.ts:32-60) | «Operator tools: RPC only; autopilot tools read prices and history from the hosted server — numbers that steer the choice, never calldata» |
| A9 | AG:48-54, AG:149-150, L:61, P:110-114 | **Устарело**: облачный MCP показан как 5 инструментов «только чтение»; их 23: менеджеры кошелька, Think Tank, Watcher, `prepare_*` (неподписанные транзакции владельца), создание менеджера через релейер за ~$0.10 USDC (x402; Base/Arbitrum/Unichain). «four tool descriptions» | Дописать абзац, убрать «four». Сказать, что через него идут платежи (create_manager, watch_subscribe) |
| A10 | AG:128-131 | **Вводит в заблуждение**: «index built with Substreams» — индекс стоит с 17.09 (wontfix), отвечает Envelop oracle | «from the Envelop history service, log scan as fallback; each answer names its source» |
| A11 | L:45 | **Вероятно, не работает**: «daily fees for the last two weeks» — data.v2 дневного ряда не даёт, The Graph не оплачен | Проверить на проде, убрать или «where available» |
| A12 | HowItWorks.tsx:139 | **Неточно**: 10% «on every fee claim» — на любой реализации (claim, reinvest, recenter, move, withdraw) | Переформулировать |
| A13 | P:249, L:29 | **Слегка вводит в заблуждение**: «never charges to move tokens out» — протокол не берёт, но конвертация на выходе платит комиссию пула | «No protocol fee on deposit or withdrawal; converting on exit pays the pool's swap fee» |
| A14 | L:33 | **Неточно**: «only address that can move its funds» — операторы двигают внутри | «…move funds out of it» |
| A15 | src/lib/start/faq.ts:11 | **Вводит в заблуждение**: «The contracts are audited» — 7 проходов в `audits/`, минимум последний — оркестрованный агентский прогон, внешний аудитор не указан | Формулировку утверждает владелец |
| A16 | faq.ts:19, StartWizard.tsx:297,301, siteCorpus.ts:31 | Цена Watcher захардкожена «2 USDC / 30 days», в коде из `priceUsdc` (0 = бесплатная бета); siteCorpus «you sign every step» — неверно в режиме агента | Брать из `watch_terms`; «…or your agent does and the Watcher checks it» |
| A17 | L:25, P:236 | Стейблкоины по сетям: PYUSD/FRAX только Ethereum, на Unichain USDT0 и нет DAI, на Base нет USDT (config/stablecoins.ts) | «availability varies by network» |
| A18 | ManagerTypes.tsx:23 | Вне диапазона нельзя докладывать — это ограничение UI (двусторонний депозит), не контракта | «the app stops two-sided deposits…» |

**Фичи, которых нет в FAQ:** перенос ликвидности (move, мост v2.2), облачный MCP как точка входа (prepare_*,
создание через релейер), Watcher, Think Tank, одна операция оператора на транзакцию, отзыв операторов при
передаче NFT, фиксированный набор пулов, неапгрейдимость менеджеров (v2.2-фичи только у новых), роль оракула
(владелец может сменить/обнулить), предупреждение EIP-7702, новая NFT-карточка, вывод в любую управляемую
валюту, чат в Hero.

## B. Скилл (`mcp/plugin/skills/envelop-mcp-lp/`, 4.9.0)

| # | Где | Что не так | Правка |
|---|---|---|---|
| B1 | релиз | **Версии разъехались**: npm mcp-lp 1.8.0 (тег `mcp-v1.8.0`) несёт скилл **4.7.0**, репо и сайт — 4.9.0 при той же версии пакета/плагина 1.8.0. Локальный сервер отдаёт агентам 4.7.0 (без prepare_*, Watcher, релейера); плагин не обновится без смены `version`. setup.md:132 неверен | Выпустить mcp-lp 1.8.1 с `plugin.json`/marketplace; в `check:skill` запретить поднимать скилл без пакета |
| B2 | SKILL.md:33-36, product.md:36-55 | **Устарело**: «создание, пополнение, вывод, операторы — только в браузере». Облачный сервер делает это через `prepare_*` (подписывает владелец) и релейер. Только в браузере остались: вывод из позиций, передача/сжигание NFT, `setPriceOracle` | Колонка «hosted tool (owner signs)»; «Cost: gas, or ≈$0.10 USDC via the relayer» |
| B3 | errors.md:71,142; сервер write.ts:296 | **Неверно**: отправляют владельца менеджера делать `setFeed`; это `onlyOwner` общего оракула Envelop (ChainlinkPriceOracle.sol:202). Владелец может только сменить оракул или действовать сам | «Ask Envelop to add the feed; or act as owner (no gate)» |
| B4 | SKILL.md:145-147, setup.md:247, product.md:67-70 | **Занижено**: оракул проверяет не только пресвопы, а каждое операторское добавление (спот, середина диапазона, фиды); оракул прописывается при создании (task_057) | «Every operator add or swap passes the oracle» |
| B5 | product.md:42,109 | **Неверно**: «up to 8 pools / max 8» — 32. Это же сидит в корпусе чата | 32 + перегенерировать корпус |
| B6 | product.md:49 | **Устарело**: move только с общей валютой — у v2.2 мост | Дописать мост |
| B7 | product.md:80-82 | **Устарело**: «last complete day + 14d avg» — сейчас скользящие 24h шлюза (task_189) | Как в tools.md:62 |
| B8 | product.md:26 | **Неточно**: salt = keccak диапазона — salt выбирает вызывающий, после recenter старый | Переформулировать |
| B9 | product.md | **Нет** Think Tank и Watcher, хотя триггеры скилла на них есть | По абзацу |
| B10 | SKILL.md:106 | «Arbitrum ≈ 0.25 s/block… seconds» — 200 блоков ≈ 50 с (setup.md:207 сам так пишет) | «under a minute on Arbitrum» |
| B11 | SKILL.md:63-65 | **Оптимистично**: «worst case… never a drain» без оговорки о потере до `maxDeviationBps` на своп | «bounded loss per op and gas — never a withdrawal» |
| B12 | tools.md:12-17 | `get_status`: нет `version`, `walletDir`, `walletError`, `chains[].intentTtlBlocks`; ловушка «bare array without wallet» устарела (task_129) | Обновить |
| B13 | tools.md:29 | `oracle_status`: не описаны `maxSpotDeviationBps`, `maxMidOffsetBps`, `feeds[]`, sequencer | Описать |
| B14 | tools.md:219, 235, 63, 72-73 | execute: `gasLimit/nonce/from/submitted`; get_brief: `scope/poolId/unconfirmed`; get_prices: `gatewayStale/At`; prepare_withdraw ≤16 items, pools ≤32, hooks=0 | Дописать |
| B15 | errors.md:42 | `rate_limited` «не сбрасывается рестартом» — верно только с `engine.enabled` | Уточнить |
| B16 | errors.md:111-123 | `internal_error` от execute может прийти уже после отправки (write.ts:1036-1050) | Предупреждение |
| B17 | errors.md:3 | Форма ошибок облачного сервера (`{error, status}`, 503) не описана; нет `PoolUninitialized`, `UnexpectedStableSpend`, `NoLegs`, `AmountNotDelivered`; sequencer down → `OperatorSwapUnverified` | Дописать |
| B18 | setup.md:205 | `maxAmountPerTx`: ключ не в нижнем регистре молча не действует (policy.ts:71) | Предупредить + задача в код (нормализовать) |
| B19 | wallet.md, SKILL.md:33 | Не сказано, что ключ владельца сервер распознаёт (`signerOwns`) и проверки оракула не идут | Дописать |
| B20 | autopilot.md:34 | `lastPass` отдаёт `get_budget`, не `get_brief` | Исправить |
| B21 | tools.md:26 | 3002 Open Volatile без пояснения | «exists in contracts, not deployed or supported» |
| B22 | `.well-known/agent-skills/` | Лежат 14 старых zip 4.2.1–4.8.0; setup.md:132 «only the current version is hosted» | Почистить или поправить текст |

## C. Описания MCP-инструментов (то, что агент видит в tools/list)

| # | Где | Что не так | Правка |
|---|---|---|---|
| C1 | insight/agent/tools.ts:242 `prepare_create_manager` | **Вводит в ошибку**: «there is no relayer yet» — релейер в проде (quote/create_manager) | Указать на quote_create_manager → create_manager; mainnet без релейера |
| C2 | mcp/server.ts:534 `propose_move` (+README:383) | **Вводит в ошибку**: «must share a currency» — v2.2 строит мост (write.ts:706-716) | Как в tools.md:170-183 |
| C3 | mcp/server.ts:475 `oracle_status` (+README:72,377) | **Вводит в ошибку**: «только для свопов»; без оракула оператор не может ничего; поля ответа шире | См. B4/B13 |
| C4 | server.ts:510 `propose_recenter` | Для оператора центр — опорная цена оракула, не пула | Дописать |
| C5 | server.ts:55-68, 574 | Поля ноги без `.describe()`: `fee` в pips (не bps!), amounts — raw base units, `slippageBps` на Stable фактически ≤5 bps | Описать |
| C6 | server.ts:621 `get_wallet.chainId` | Параметр игнорируется | Реализовать фильтр или убрать |
| C7 | server.ts:381 `list_chains` | Обещает `name`, которого нет | Убрать «name» |
| C8 | server.ts:228,234 `setup_write_config` | «reconnect» делает человек; ссылка на несуществующее `get_status.searched` (есть `configSearched`) | Исправить |
| C9 | write.ts:1363 подсказка `next` | Называет несуществующий `mcp.config.json` | «in the config (get_status.configPath)» |
| C10 | config.ts:37, README:141 | `requireSimulate` — мёртвый флаг | Убрать/пометить |
| C11 | insight/agent/prepare.ts:118 | `strategy` не снимает требование `chainId` (422 при несовпадении) | Дописать |
| C12 | insight/agent/tools.ts:157,103 | Watcher: цена захардкожена; «USDC on Base/Arbitrum», а terms называют только первую сеть | «the price watch_terms returns»; terms — все сети |
| C13 | insight/agent/relayer.ts:174 и др. | Аннотации: `create_manager` `destructiveHint:false` при списании USDC; `quote_create_manager` `readOnlyHint:true`, хотя создаёт quote | `destructiveHint:true`; `readOnlyHint:false` |
| C14 | insight `rank_pools` | Не описаны `gatewayStale/At`; резерв subgraph (не оплачен) | Дописать |
| C15 | AG:96 | «Claude Desktop» под командой `claude mcp add` — в Desktop подключение через Settings → Connectors | Разделить |
| C16 | mcp/README.md:313-318, 243, 70-71, 351, 437 | Таблица версий 1.0.0/4.0.0, «four tool descriptions», нет move | Обновить |
| C17 | qa-workspace `docs/agents/agent-mcp-architecture.md` | CLAUDE.md называет «сверенной по коду», но она от 13.08: mcp 0.7.0, 24 инструмента, нет insight | Пересверить или пометить «устарело» |

## План правок (предложение)

1. **Сайт/FAQ** (A1–A18 + новые пункты FAQ: Watcher, Think Tank, move, облачный MCP с релейером), перегенерация
   корпуса чата. Формулировку про аудит (A15) — с владельцем.
2. **Скилл** (B2–B22) + **релиз mcp-lp 1.8.1** с синхронизацией скилла (B1).
3. **Описания инструментов** (C1–C14) в `mcp/server.ts`, `insight/` — это код: тесты `skill.check`, выкат insight.
4. **Документы** (C16–C17).

## Выполнено

- **Пакет 1 — сайт и FAQ (task_262, 14.11).** A1–A14, A16–A18: убрано «auto-compounding» (FAQ, лендинг,
  ManagerTypes, OG-картинки, мета страницы менеджера, llms*.txt); набор пулов фиксируется при создании;
  move в FAQ/ManagerTypes/AgentTrustBoundary; права оператора с разделением Stable/Volatile, «одна операция
  на транзакцию», отзыв при передаче NFT, честная строка о проскальзывании; 10% при любой реализации;
  стейблкоины по сетям; NFT-карточка v2.2 вместо APR; «≥» только у менеджеров до v2.1; облачный MCP с
  prepare_*/релейером/Watcher/Think Tank на лендинге, /agents и в llms*.txt; неверный тезис «no outbound call
  except to the chain» заменён; Substreams убран; Claude Desktop — через Connectors. Новые вопросы FAQ:
  move, Think Tank, Watcher. A15 («audited») — временно «review reports are published», ждёт решения владельца.
- **Пакеты 2–3 — скилл и описания инструментов (task_263, 14.11), релиз mcp-lp 1.9.0 + скилл 4.10.0,
  insight 0.8.1.** B1–B22 и C1–C14: npm-пакет снова несёт текущий скилл; «только в браузере» → подпись
  владельца в браузере или через `insight/prepare_*`; 32 пула; оракул на каждом операторском add, фид
  добавляет Envelop; мост v2.2 в move; NFT-карточка v2.2; учёт комиссий v2.1; 24h APR; Think Tank и Watcher
  в product.md; формы ответов get_status/oracle_status/execute; регистр ключей maxAmountPerTx; lastPass в
  get_budget; описания propose_move/oracle_status/propose_recenter/полей ноги/list_chains/setup_write_config/
  execute_*; `get_wallet` фильтрует по chainId; подсказка про конфиг; insight: релейер в prepare_create_manager,
  chainId при strategy, цена Watcher из watch_terms, аннотации платных инструментов (create_manager и
  watch_subscribe — destructive, quote — не read-only), gatewayStale в rank_pools. mcp/README: версии, move,
  оракул. Осталось: C17 (карта контура в qa-workspace), B22 (старые zip — оставлены намеренно, текст исправлен).
- **A15 и хвост A1 (task_264, 14.11).** Владелец выбрал формулировку про аудит: «seven AI-assisted security
  reviews run with Anthropic's Claude models; the reports are published in the repository. No review removes
  all risk.» — без «audited by Anthropic» (Anthropic аудит не проводил; в отчётах модель названа только в
  2026-05-17: Opus). «auto-compounding» убрано из `config/app.ts` (meta description, summary, keywords) —
  проход аудита его пропустил.
