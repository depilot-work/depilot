# task_248: Чужой менеджер — без кнопок владельца и оператора

Владелец, 2026-11-12: «Если открыть чужой менеджер (не будучи его владельцем или оператором), UI не
должен показывать функции, доступные только владельцу или оператору».

## Симптом

Кошелёк, который не владеет менеджером и не стоит у него оператором (или вовсе без кошелька), видел на
`/manager/<chain>/<address>` всё то же, что владелец:

- на карточке позиции — «Collect fees», «Move», «Recenter» и их попапы; ссылка `?recenter=<salt>` из
  сообщения Сторожа открывала попап recenter;
- чипы «Idle on manager» вели на `/withdraw` с предзаполненной суммой;
- вкладки Allocate и Withdraw, а на них — формы целиком, включая `VolatileAllocate` с `?strategy=`;
- на баннере стратегии — «Place liquidity as the playbook says», крестик «Leave the strategy» (пока
  привязка не общая) и «Run it with an agent»;
- на Operators — неактивные «Revoke»/«Add», а в Advanced — «Danger zone» с пояснениями «Only the owner…»;
- плашку «Connect descriptor / Update descriptor» с кнопкой, которая только для владельца.

Любая из этих кнопок для такого кошелька кончается ревертом (`NotOwnerNFT` / `NotAuthorized`).
Обратная ошибка: «Recenter» в «Watcher advises» показывался только владельцу, хотя `recenter` контракт
разрешает и оператору.

## Доказательство

- Контракт (`uniswap-smart-wallet/src`): `withdrawTo`, `setOperator`, `setPriceOracle`,
  `setPositionDescriptor` — `onlyOwnerNFT`; `allocate`, `allocateFrom`, `reinvest` (Stable),
  `allocate`, `recenter`, `moveLiquidity` (Volatile), `claimFees` (оба) — `_requireAuthorized()`
  (`onlyAuthorized`: владелец NFT или `operators[msg.sender]`). Депозит — обычный `transfer`/`receive()`,
  его может сделать кто угодно (`src/hooks/useDeposit.ts`).
- UI до правки: `PositionCard` рисовал «Collect fees» безусловно, `Recenter`/`Move` — по `isVol`;
  `IdleSummary` получал `withdrawBase` всегда; `ManagerNav` — фиксированный список вкладок; страницы
  `/allocate`, `/withdraw` не спрашивали роль. `allocate/page.tsx` и `VolatileAllocate.tsx` считают
  `isOwner = !account || !info || …` — истина без кошелька: это умолчание для оракул-проверок
  оператора, гейтить по нему нельзя.

## Причина

Роли «оператор» в приложении не было. Был `isOwner` в трёх разных формах (`useManagerView` — по
`managerConfig.owner`, `useIsManagerOwner` — отдельный `ownerOf(1)`, инвертированный в allocate), и
гейтился по нему только Сторож и Operators. Остальные кнопки ни о ком не спрашивали.

## Что сделано

- **Хук роли `src/hooks/useManagerRole.ts`** → `{ role: "owner" | "operator" | "visitor", loading,
  isOwner, canOperate }`. Решение — чистая `resolveRole`.
  - Владелец — из `useManagerInfo` (тот же `UniLens.managerConfig`, что у `useManagerView`; запрос общий
    по ключу, второго нет).
  - Оператор — `operators(address)` самого менеджера: ровно тот mapping, который проверяет
    `onlyAuthorized`. Читается только для подключённого кошелька, который не владелец. Это один
    `eth_call` вместо `useOperators` (lens-список + фолбэк-скан логов + машинерия записи) — дешевле и
    без «список неполный» на старых клонах.
  - Без кошелька — посетитель сразу, без единого чтения. Ошибка чтения оператора — посетитель.
  - Пока роль неизвестна, `isOwner`/`canOperate` ложны и `loading` истинен: кнопки не появляются и не
    исчезают.
- **`RoleGate`** (`src/components/manager/RoleGate.tsx`) для `/allocate` и `/withdraw`: вместо формы
  — «Only the owner (or an operator) can …», подсказка подключить нужный кошелёк и ссылка «Back to the
  portfolio». Без редиректа. Пока роль грузится — пусто. Форма для посетителя не монтируется вовсе,
  значит и её чтения (ликвидность пулов, APR, портфель) не идут. Для этого тело страниц вынесено в
  `AllocateForm` / `WithdrawForm`, `BackLink` и вкладки остались снаружи.
- **Страница менеджера**: `onCollect`/`onRecenter`/`onMove` передаются карточке только при
  `canOperate` (`onCollect` в `PositionCard` стал необязательным); `?recenter=` открывает попап только
  тому, кто может; ссылки чипов idle на Withdraw — только владельцу; `DescriptorNotice` — только
  владельцу; «No open positions yet. Use Allocate…» — без второй фразы для посетителя. `isOwner` из
  `useManagerView`, который `RecenterModal`/`MoveModal` читают для оракул-границ оператора, не тронут.
- **`WatchAdviceCard`**: проп `isOwner` → `canAct`; «Recenter» теперь видит и оператор. Текст совета
  остаётся всем.
- **`ManagerNav`**: Allocate — владельцу и оператору, Withdraw — владельцу, пока роль грузится — ни та
  ни другая. Portfolio, Deposit, Operators — всем.
- **Баннер стратегии**: «Place liquidity…» и «Run it with an agent» — владельцу и оператору; крестик,
  «Follow these N…» и «Save to all devices» — владельцу. Описание стратегии и «At start» — всем.
  `WatchPanel` берёт `isOwner` пропом от баннера; `useIsManagerOwner` (отдельный `ownerOf(1)`) удалён —
  один источник владельца.
- **Operators**: список и цифры оракула — всем; «Revoke», карточка «Add operator» и «Danger zone»
  (transfer/burn) — только владельцу; вместо «changes will revert» — одна строка «Only the owner (…)
  can add or revoke operators, wire the oracle, transfer or burn this manager». `OracleSection`
  принимает `isOwner: undefined` = «ещё не знаем» и тогда молчит.

### Матрица

| Действие | owner | operator | visitor |
|---|:-:|:-:|:-:|
| Портфель: позиции, балансы, история, TVL, советы Сторожа текстом | ✓ | ✓ | ✓ |
| Deposit (вкладка и форма) | ✓ | ✓ | ✓ |
| Operators: список, цифры оракула | ✓ | ✓ | ✓ |
| Collect fees / Reinvest | ✓ | ✓ | — |
| Recenter (карточка, «Watcher advises», `?recenter=`) | ✓ | ✓ | — |
| Move | ✓ | ✓ | — |
| Allocate (вкладка, Stable и Volatile, `?strategy=`), «Place liquidity as the playbook says» | ✓ | ✓ | — |
| «Run it with an agent» | ✓ | ✓ | — |
| Withdraw (вкладка, форма, swap idle, ссылки с чипов idle) | ✓ | — | — |
| Add / Revoke operator, «Use default oracle», Transfer, Burn | ✓ | — | — |
| Connect / Update descriptor | ✓ | — | — |
| Стратегия: «Follow these N», «Save to all devices», × (leave) | ✓ | — | — |
| Сторож: включить/выключить, оплатить, продлить, Telegram | ✓ | — | — |

## Проверка

- Юнит: `src/hooks/useManagerRole.test.tsx` (11) — решение и цена: без кошелька ноль чтений, владелец
  без `operators()`, чужой кошелёк — один `operators(address)`; ошибка чтения → посетитель; пока не
  знаем — ничего не разрешено. `src/components/manager/roleGating.test.tsx` (14) — вкладки по ролям и
  во время загрузки, `RoleGate` (посетитель, оператор против owner-гейта, пусто при загрузке),
  `WatchAdviceCard`, `PositionCard` без обработчиков, баннер стратегии для трёх ролей.
- Прогон как в CI — результаты ниже.

Прогон 2026-11-12 (node 24.21, корень + `mcp/` + `insight/` `npm ci`, как в CI):

- `npm run lint` — 0 ошибок; `npm run typecheck` — чисто.
- `npm run coverage -- --testTimeout=20000` — 175 файлов, 2433 теста, все зелёные; All files 95.47 % lines.
  (Без `npm ci` в `mcp/` и `insight/` падают 17 файлов этих проектов на отсутствующих зависимостях — это
  окружение, не код; CI ставит все три.)
- `npm run build` — успешно.
- `npm run test:visual` — первый прогон 44 прошло, 26 упало: все 26 — экраны менеджера
  (portfolio/positions/expanded/allocate/deposit/withdraw/operators, desktop+mobile).

### Visual: почему поменялись снимки

Фикстуры visual записаны с менеджеров, владельцем которых мок-кошелёк **не является**:
по записанному `managerConfig` `0xb70Ec5…` на Ethereum принадлежит `0x…dEaD` (сожжён), и старый бейзлайн Operators прямо писал «Connected wallet isn't the owner (0x0000…dEaD);
changes will revert». `POSITIONS_MANAGER` на Arbitrum тоже не мок-кошелька. То есть набор снимал вид
посетителя, только раньше посетителю показывались кнопки владельца. Теперь на снимках:

- вкладки — Portfolio, Deposit, Operators (без Allocate и Withdraw) — отсюда сдвиг на всех экранах
  менеджера, включая Deposit на mobile;
- portfolio/positions — без «Collect fees», «Move», «Recenter»; чипы idle — без ссылки «↗» на Withdraw;
- allocate и withdraw — строка `RoleGate` вместо формы;
- operators — без «Add operator» и «Danger zone», с одной строкой «Only the owner …».

Бейзлайны 24 PNG обновлены (`playwright test -g manager- --update-snapshots`), снимки просмотрены
глазами.

Второй прогон с новыми снимками упал на тех же 26 по другой причине: «requests with no fixture» —
`rpc:1:eth_call:…` и `rpc:42161:eth_call:…`. Это и есть новое чтение роли: мок-кошелёк не владелец,
значит хук спрашивает `operators(0xB729…93B2)` у обоих менеджеров. Перезаписывать фикстуры целиком
(`VISUAL_RECORD=1`) не стал — это обновило бы и все остальные записанные ответы. Вместо этого в
`e2e/fixtures/visual-api.json` добавлены ровно два `rpcinner:` ответа `false` (проверено вживую
2026-11-12 через Blockscout `read_contract`: `operators(0xB729…)` = false на `0xb70Ec5…` в Ethereum и
на `0xa3d8…bb04` в Arbitrum). После этого: экраны менеджера 26/26, остальные 44 не менялись и прошли в
обоих прогонах — итого 70/70.

**Потеря покрытия:** формы Allocate (Stable) и Withdraw и кнопки карточки позиции в visual больше не
снимаются — у мок-кошелька нет менеджера в фикстурах. Вернуть можно, перезаписав фикстуры
(`VISUAL_RECORD=1`) на менеджере, которым владеет `0xB729…93B2` (или сделав его оператором одного
из записанных), — отдельной задачей, это живые RPC и выбор менеджера.

## Сомнительное / осталось

- Крестик баннера для посетителя с необщей привязкой был локальным действием (убрать `?strategy` и
  забыть привязку в этом браузере), ничего не подписывал. Скрыт по требованию «close/leave — только
  owner»; посетитель уходит со страницы обычной ссылкой.
- «Run it with an agent» скрыт от посетителя: команда ставит стратегию агенту, который действует как
  оператор этого менеджера. Если её хочется показывать как витрину — вернуть одной строкой.
- Подсказка в `RecenterModal`/`MoveModal`/allocate-нотисах по-прежнему различает владельца и «не
  владельца» (= оператор) — посетитель туда больше не попадает, так что «не владелец» там теперь
  действительно оператор.

## Дополнение (владелец, 2026-11-12)

Решения агента подтверждены, кроме крестика: **посетителю (не владелец и не оператор) баннер стратегии не
показывается вовсе**. `ManagerStrategyBanner` возвращает `null`, пока роль не определена и для посетителя.
Тест `roleGating.test.tsx`: «a visitor does not see the strategy card at all», «shows nothing until the role is
known». Visual 70/70 без изменений снимков (в фикстурах баннера у посетителя нет).
