# task_254 — окно EIP-7702 перекрыто страницей (Modal в портал)

**Симптом.** Пункт «EIP-7702 delegation» в меню адреса открывает окно, но его закрывает вёрстка
страницы (плашка с менеджерами): видна только полоса в шапке.

**Причина.** Шапка — `sticky z-40 backdrop-blur-[14px]`. Элемент с `backdrop-filter` (как и `filter`,
`transform`) становится containing block для `position: fixed` потомков: `fixed inset-0` оверлея
Modal'а растягивается на шапку, а не на окно браузера, и его `z-[80]` действует внутри стэкинг-контекста
шапки. DelegationDialog — первый Modal, который рендерится внутри шапки (из AccountMenu).

**Сделано.** `Modal` рендерится через `createPortal(…, document.body)` — для всех модалок, чтобы
ловушка не повторилась у следующей. Тест `Modal.test.tsx`: оверлей — прямой ребёнок `<body>`, вне
`backdrop-blur`-предка. `StartWizard.test.tsx` ищет кнопки по `baseElement`.
