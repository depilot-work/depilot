# task_253 — меню адреса: делегация EIP-7702 и как её снять

Владелец, 2026-11-13: «Отмена делегации 7702 в меню с адресом… 7702 может приводить к неожиданным действиям
для владельца EOA… проверять, есть ли в текущей сети эта делегация, и дать возможность её снять… отдельный пункт
меню и попап».

## Решение (stack-advisor, 2026-11-13)

* **Обнаружение.** `eth_getCode` подключённого адреса на всех 5 сетях приложения (через `/api/rpc`), код
  `0xef0100 ‖ delegate` → делегат (`parseDelegation`). Все сети, не только текущая: авторизация с chain_id 0
  действует везде, sweeper'ы этим пользуются. 7702 активен на всех наших сетях (Pectra, Isthmus, ArbOS 40).
* **Снять из сайта нельзя.** viem `signAuthorization` не работает с JSON-RPC-аккаунтами; MetaMask отклоняет
  внешние type-4 tx; у Rabby нет `wallet_signAuthorization` (-32601); Trust Wallet выкидывает
  `authorizationList` и шлёт пустую tx (газ потрачен, делегация на месте). Кнопки «Снять», которая не может
  сработать, нет — попап ведёт в кошелёк: шаги для MetaMask (Account details → Smart account) и Rabby
  (Approvals → EIP-7702), общий текст для остальных, revoke.cash для просмотра, «Check again».
* **Кто делегат.** Публичного реестра нет; свой allowlist (одни CREATE2-адреса на всех сетях, код проверен
  13.11 на 1/8453/42161/130): MetaMask EIP7702StatelessDeleGator v1.3.0, Simple7702Account (EP 0.8/0.9), Ambire,
  Coinbase EIP7702Proxy. Известный → нейтрально «штатная функция кошелька»; иначе — жёлтое «Unknown contract —
  check it» (не «вредоносный») и совет сначала вывести активы на новый адрес.
* **UI.** Пункт меню «EIP-7702 delegation» со статусом (None / Active · N networks / Checking…), попап со списком
  по сетям. На кнопке адреса — метка «7702»: нейтральная, если делегирована текущая сеть кошелька; жёлтая, если
  где-либо неизвестный делегат.

Файлы: `src/lib/delegation7702.ts`, `src/hooks/useDelegations.ts`, `src/components/DelegationDialog.tsx`,
`AccountMenu.tsx`, `Header.tsx`; тесты `AccountMenu.delegation.test.tsx` (8); фикстуры visual — реальный
`eth_getCode` адреса владельца (делегирован на MetaMask Smart Account в 1, 42161, 130 на 13.11).

## Осталось

* Предупреждение рядом с withdraw/close: если владелец делегирован на неизвестный контракт, выводимое может
  уйти sweeper'у (`receive`/`onERC721Received` делегата).
* x402 EIP-3009 и Permit2 у делегированного EOA идут по ветке ERC-1271 (код у адреса есть) — форк-тест с
  MetaMask DeleGator на Base/Arbitrum.
* Пересмотреть через 3–6 мес.: если кошельки дадут `wallet_signAuthorization`/5792-capability — кнопка «Снять»
  по feature-detect.
