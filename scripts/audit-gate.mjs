#!/usr/bin/env node
// Ворота безопасности зависимостей для CI: падает на high/critical в рантайме, кроме явно принятых.
// Смотрит три lockfile'а — корень, insight/ и mcp/ (последний с dev, см. DIRS).
//
// Почему не голый `npm audit --omit=dev --audit-level=high`: часть high остаётся принятым риском до
// миграции на wagmi 3 (мажор, отдельная задача — см. hygiene.md). Голая команда падала бы на них
// каждый прогон, а всегда красный ворот отключают через неделю — и становится как было. Задача
// task_067 завела этот ворот именно потому, что его не было вовсе и в проде накопилось 8 high.
//
// Поэтому: принятое перечислено поимённо — каталог, пакет и id advisory, — с причиной и с условием
// снятия. Всё остальное валит сборку.
//
//   node scripts/audit-gate.mjs
//
// Осознанно НЕ используется `npm audit fix --force` и никакой автоправки: обновление — всегда
// отдельная задача, никогда не «заодно».

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const WAGMI2 = "миграция wagmi 2 → 3, hygiene.md п.7";
const ZOD3 = "GHSA-mrhx-c7xc-m3w5";
const DECODE_URI = "GHSA-qr28-fpjm-wq7f";
const AXIOS = ["GHSA-3pq3-5fj3-cg6v", "GHSA-542g-h47m-68v8", "GHSA-gcfj-64vw-6mp9", "GHSA-m8m8-qj5v-23w3", "GHSA-mghh-pgcx-3jjj", "GHSA-x97p-jq2g-jp4f"];

/**
 * Принятый риск. Запись действует только в своём каталоге (`dir`) и только на перечисленные advisory
 * (task_214): до неё принятие шло по имени пакета во всех трёх lockfile'ах, и новый high в `zod` 4 у
 * `mcp/` прошёл бы как «принятый» ради `zod` 3 в корне. Новый advisory того же пакета блокирует, пока
 * его id не внесён сюда осознанно. Каждая запись обязана нести причину и то, чем она снимается, —
 * иначе через месяц никто не вспомнит, почему оно здесь, и список станет свалкой.
 */
export const ACCEPTED = [
  { dir: ".", name: "axios", advisories: AXIOS, reason: "приходит транзитивно через @coinbase/cdp-sdk (коннектор wagmi 2)", clearedBy: WAGMI2 },
  // task_208 (2026-10-25): GHSA-mrhx-c7xc-m3w5 закрыт только в zod 4.6.6, у zod 3 исправления нет.
  // zod 3 тянут коннекторы кошельков стека wagmi 2 и валидируют им собственные конфиги в браузере;
  // перевод на zod 4 ломает их API. Остальные имена ниже помечены только из-за этой копии zod
  // (их собственные viem/abitype подняты overrides в package.json).
  { dir: ".", name: "zod", advisories: [ZOD3], reason: "zod 3 под коннекторами wagmi 2, у ветки 3.x исправления нет", clearedBy: WAGMI2 },
  { dir: ".", name: "@coinbase/cdp-sdk", advisories: [...AXIOS, ZOD3], reason: "уязвим только через zod 3 / axios стека wagmi 2", clearedBy: WAGMI2 },
  ...[
    "@reown/appkit",
    "@reown/appkit-controllers",
    "@reown/appkit-pay",
    "@reown/appkit-scaffold-ui",
    "@reown/appkit-ui",
    "@reown/appkit-utils",
    "@reown/appkit-wallet",
    "@wagmi/connectors",
    "@walletconnect/ethereum-provider",
  ].map((name) => ({ dir: ".", name, advisories: [ZOD3, DECODE_URI], reason: "уязвим только через zod 3 / query-string стека wagmi 2", clearedBy: WAGMI2 })),
  // 2026-11-01: GHSA-qr28-fpjm-wq7f — квадратичный разбор percent-кодировки в decode-uri-component
  // ≤0.5.0. Тянет query-string 7 из @walletconnect/utils (коннектор WalletConnect, разбор wc:-URI в
  // браузере пользователя — DoS своей же вкладки). Исправление — только 0.5.1, ESM-only, а query-string
  // 7 — CJS; подменять override'ом под коннектором кошелька не стали. Уходит с wagmi 3 (query-string 9.4.2+).
  ...["@walletconnect/core", "@walletconnect/sign-client", "@walletconnect/universal-provider", "@walletconnect/utils", "query-string", "decode-uri-component"].map(
    (name) => ({ dir: ".", name, advisories: [DECODE_URI], reason: "decode-uri-component 0.2 под query-string 7 коннектора WalletConnect (wagmi 2)", clearedBy: WAGMI2 }),
  ),
];

/**
 * Каталоги, у каждого свой lockfile (task_168). До неё гейт смотрел только корень, и critical
 * `proxy-addr` и high `@modelcontextprotocol/sdk` в `insight/` неделю лежали при зелёном пайплайне.
 *
 * `mcp/` — с dev: его бандл собирает `esbuild` из devDependencies, так что в опубликованный пакет
 * уходит в том числе то, что npm считает dev. Корень и `insight/` — только рантайм, как раньше.
 */
export const DIRS = [
  { dir: ".", omitDev: true },
  { dir: "insight", omitDev: true },
  { dir: "mcp", omitDev: false },
];

const SEVERE = new Set(["high", "critical"]);

/**
 * High/critical advisory id пакета: свои (`via` — объекты) и те, через которые он уязвим транзитивно
 * (`via` — имена других пакетов, по цепочке). Id — хвост `url` (GHSA-…), иначе `source`.
 */
export function advisoriesOf(vulns, name, seen = new Set()) {
  if (seen.has(name)) return [];
  seen.add(name);
  const out = new Set();
  for (const via of vulns[name]?.via ?? []) {
    if (typeof via === "string") for (const id of advisoriesOf(vulns, via, seen)) out.add(id);
    else if (SEVERE.has(via.severity)) out.add(String(via.url ?? "").split("/").pop() || String(via.source));
  }
  return [...out].sort();
}

/** Разбор отчётов `npm audit --json` по каталогам: что принято, что блокирует. */
export function evaluate(reports, accepted = ACCEPTED) {
  const ok = [];
  const blocking = [];
  for (const { dir, report } of reports) {
    const vulns = report.vulnerabilities ?? {};
    for (const [name, v] of Object.entries(vulns)) {
      if (!SEVERE.has(v.severity)) continue;
      const ids = advisoriesOf(vulns, name);
      const entry = accepted.find((a) => a.dir === dir && a.name === name);
      const unaccepted = entry ? ids.filter((id) => !entry.advisories.includes(id)) : ids;
      if (entry && unaccepted.length === 0) ok.push({ dir, name, severity: v.severity, advisories: ids, entry });
      else blocking.push({ dir, name, severity: v.severity, advisories: ids, unaccepted, partly: !!entry });
    }
  }
  return { ok, blocking };
}

function audit({ dir, omitDev }) {
  try {
    // `npm audit` завершается ненулевым кодом при наличии уязвимостей — это не ошибка запуска,
    // поэтому вывод берём и из успешного, и из неуспешного случая.
    return execFileSync("npm", ["audit", ...(omitDev ? ["--omit=dev"] : []), "--json"], { encoding: "utf8", cwd: dir });
  } catch (e) {
    if (e.stdout) return e.stdout;
    console.error(`audit-gate: не удалось получить отчёт npm audit (${dir})`);
    process.exit(2);
  }
}

function main() {
  const { ok, blocking } = evaluate(DIRS.map((d) => ({ dir: d.dir, report: JSON.parse(audit(d)) })));
  for (const { dir, name, severity, advisories, entry } of ok) {
    console.log(`audit-gate: ПРИНЯТО  ${severity.padEnd(8)} ${name} (${dir}) ${advisories.join(", ")} — ${entry.reason}; снимется: ${entry.clearedBy}`);
  }
  if (blocking.length === 0) {
    console.log(`audit-gate: непринятых high/critical нет в ${DIRS.map((d) => d.dir).join(", ")} (принято: ${ok.length})`);
    process.exit(0);
  }
  console.error("");
  for (const { dir, name, severity, unaccepted, partly } of blocking) {
    console.error(`audit-gate: БЛОКИРУЕТ ${severity.padEnd(8)} ${name} (${dir}) ${unaccepted.join(", ")}${partly ? " — новый advisory у принятого пакета" : ""}`);
  }
  console.error("");
  console.error("Разбор: npm audit --omit=dev в указанном каталоге (в mcp/ — без --omit=dev)");
  console.error("Если это осознанно принимаемый риск — внести { dir, name, advisories: [GHSA-…] } в ACCEPTED");
  console.error("в scripts/audit-gate.mjs с причиной и условием снятия, а не понижать порог целиком.");
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
