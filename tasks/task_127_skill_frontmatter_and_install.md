# task_127 — Скил не ставится: невалидный YAML во frontmatter и мёртвая команда `npx skills add <zip>`

**Статус:** done (2026-09-25) · **Ветка:** `task/127-skill-frontmatter-yaml` · **Severity:** S2 (скил не
устанавливается и не обновляется по инструкции с сайта; деньги не задеты) · **Источник:** жалобы
пользователей: «SKILL.md содержит невалидный YAML в поле description (неэкранированное двоеточие)»

## Симптом

Пользователь идёт по инструкции на https://unisafe.envelop.is/agents и получает одно из двух:

- агент (Codex и т. п.) сообщает, что `SKILL.md` содержит невалидный YAML в `description`;
- `npx skills add https://unisafe.envelop.is/skills/envelop-mcp-lp-latest.zip` отвечает
  `No skills found at this URL. Make sure the server has a /.well-known/agent-skills/index.json …`.

## Доказательство

```
$ python3 -c 'import yaml; yaml.safe_load(open("…/SKILL.md").read().split("---\n")[1])'
yaml.scanner.ScannerError: mapping values are not allowed here
  in line 2, column 344: … (local, holds the operator key: allocate idle balance …
```

`skills` 1.5.18 и 1.7.0 на живом URL: `No skills found` (1.5.18), `No skills found for the scoped path
'/skills/envelop-mcp-lp-latest.zip'` (1.7.0). Локальный сервер с каталогом, но старым `description` — тоже
`No skills found`: CLI разбирает frontmatter через `yaml.parse` и выбрасывает скил молча.

## Корень

Две независимые причины, одна и та же ошибка у пользователя:

1. `691f8eb` (#88, 2026-09-05) вписал в `description` «operator key: allocate» и «no key: position».
   Плоский YAML-скаляр не может содержать `": "`. Ушло в mcp 1.0.0–1.2.0 и в zip сайта. `check:skill`
   читает frontmatter регулярками и этого не видел; `claude plugin validate` — тоже (проверено).
2. `skills` CLI больше не принимает прямой URL на zip: HTTP-источник = каталог
   `/.well-known/agent-skills/index.json` (Agent Skills Discovery 0.2.0), архив из каталога должен иметь
   `SKILL.md` в корне. У нас каталога не было (генератор оставил его «на потом»), а zip — с папкой-префиксом
   под claude.ai.

## Сделано

- `description`: два двоеточия → точка с запятой. Скил 4.2.1, пакет/плагин 1.2.1, CHANGELOG.
- `mcp/skill.check.ts`: каждое незакавыченное значение frontmatter проверяется по правилам plain-скаляра
  (нет `": "`, `" #"`, хвостового `:` и ведущего индикатора) — на старом файле падает с номером строки.
  §9 проверяет каталог: схема 0.2.0, `archive`, имя по версии, digest = байты, `SKILL.md` в корне архива,
  `SKILL_INSTALL` = голый хост.
- `scripts/gen-agent-dist.mjs`: второй архив (те же файлы, `SKILL.md` в корне) по версионному имени +
  `index.json`. Формат выбран с `stack-advisor`: только v2 (v1 в RFC устарел, `skill-md` теряет
  `references/`), индекс ссылается на версионный архив, не на `-latest`.
- `next.config.mjs`: индекс `no-cache`, архив `immutable`.
- Сайт (`/agents`, лендинг), `llms*.txt`, README пакета, `references/setup.md`, дек: команда
  `npx skills add https://unisafe.envelop.is`; на `/agents` добавлены шаги обновления —
  `npx skills update envelop-mcp-lp`, для Claude Code `/plugin marketplace update envelop` +
  `/plugin update unisafe@envelop` (и перезапуск), для claude.ai — повторная загрузка zip.
- Проверено `skills@1.7.0` против локальной раздачи `public/`: `add` ставит 6 файлов, `update` проходит.

## Не в этой задаче (сделано в task_128)

- `.gitignore`: `!/public/skills/*.sha256` не работает внутри игнорируемой `/public/skills/`, поэтому
  записи опубликованных версий после 3.4.0 в git не попали и правило §10 («опубликованная версия
  неизменна») держится только на локальной машине. Лечится `/public/skills/*` вместо `/public/skills/`.
