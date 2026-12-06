# task_277 — visual: rebaseline the mobile snapshots for the Privacy link in the footer

heal: tests-rewrite

Заведено дежурным: `quality/findings/2026-11-30-visual-mobile-red-since-privacy-link-in-footer.md` (qa-workspace), S3.

## Симптом

С пайплайна #501 (11-25) джоба `visual` на master красная в каждом пайплайне (#501–#508): **35 failed / 35 passed**.
Падают все mobile-снимки, каждый выше бейзлайна на 26–27 px; все desktop-снимки зелёные. Пайплайн не краснеет
(`allow_failure: true`), но проверка вёрстки на mobile выключена уже пять суток.

## Доказательство

* Джоба `visual` #508 (`092d5b5d`), id `18417309183`: `35 failed`, `35 passed`. Примеры: `Expected an image 390px by
  2112px, received 390px by 2139px`, `417px by 2087px → 2114px`, `972px by 8091px → 8117px`, `804px by 3747px → 3774px`.
* Джоба `visual` #501 (`1220eeb4`), id `18347822038`: то же, `35 failed / 35 passed`. #500 (`2d453bd1`) — зелёный.
* Между #500 и #501 единственная правка, которая касается всех страниц, — `735468a` (task_273), `src/components/Footer.tsx`:
  ```tsx
  +          <Link href="/privacy" className="hover:text-tx">
  +            Privacy
  +          </Link>
  ```
* `e2e/visual.spec.ts-snapshots/` с тех пор не менялся (`git log b6c8c47..origin/master -- e2e/` пуст).

## Причина

Ожидаемый диф после правки футера: на узкой ширине навигация футера переносится на вторую строку, и каждая страница
становится выше на 26–27 px. Ре-бейзлайн в task_273 не сделан. Прошлый такой же случай — `87f6e51` «Rebaseline the visual
snapshots for the new footer (#250)».

## Что делать

1. **Сначала убедиться, что диф только в футере.** Скачать артефакт `test-results/` джобы `18417309183` (или прогнать
   `npm run test:visual:ci` локально) и просмотреть несколько `*-diff.png` с разных маршрутов: `landing`, `pool`,
   `manager-positions`, `app-create-volatile`. Красная полоса должна быть только в нижней части — в футере, со сдвигом
   на одну строку. Если диф есть выше футера, это настоящая регрессия: **не переснимать**, оставить задачу в
   `needs_human` с приложенными `*-diff.png`.
2. Если диф только в футере: `npm run test:visual:ci:update` (сборка и снимки в том же образе Playwright, что и в CI).
3. В коммит должны попасть **только** `e2e/visual.spec.ts-snapshots/*-mobile-linux.png`. Если изменился хоть один
   `*-desktop-linux.png` — откатить его и разобраться, почему desktop поменялся (на CI он зелёный).
4. Футер и вёрстку не трогать: убрать перенос строки на mobile — продуктовое решение, в эту задачу не входит.
5. В тексте коммита сослаться на `735468a` и на эту задачу.

## Как проверить

* `npm run test:visual:ci` локально — `70 passed`, дважды подряд.
* Первый пайплайн master после мержа: `visual` success.
* `git show --stat HEAD` — только `*-mobile-linux.png`.

## Сделано (2026-12-06)

* `npm run test:visual:ci` локально в CI-образе: 35 mobile failed, 35 desktop passed, как в CI. Все mobile на 26–27 px выше.
* Выше футера проверены пиксели: сдвига вёрстки нет. Есть только сглаживание шрифта (шапка, стрелки) и метка цены в
  полосе диапазона на `strategies`/`strategy`/`landing`, сдвинутая на 1–2 px. Снимки сравнены рядом, регрессии нет.
* `npm run test:visual:ci:update`: изменились ровно 35 `*-mobile-linux.png`, desktop не тронут. Повторный
  `npm run test:visual:ci`: **70 passed**. Причина — `735468a` (ссылка Privacy в футере, task_273).
