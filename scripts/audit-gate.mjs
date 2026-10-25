#!/usr/bin/env node
// Ворота безопасности зависимостей для CI: падает на high/critical в рантайме, кроме явно принятых.
// Смотрит три lockfile'а — корень, insight/ и mcp/ (последний с dev, см. DIRS).
//
// Почему не голый `npm audit --omit=dev --audit-level=high`: два high остаются принятым риском до
// миграции на wagmi 3 (мажор, отдельная задача — см. hygiene.md). Голая команда падала бы на них
// каждый прогон, а всегда красный ворот отключают через неделю — и становится как было. Задача
// task_067 завела этот ворот именно потому, что его не было вовсе и в проде накопилось 8 high.
//
// Поэтому: принятое перечислено поимённо, с причиной и с условием снятия. Всё остальное валит сборку.
//
//   node scripts/audit-gate.mjs
//
// Осознанно НЕ используется `npm audit fix --force` и никакой автоправки: обновление — всегда
// отдельная задача, никогда не «заодно».

import { execFileSync } from "node:child_process";

/**
 * Принятый риск. Каждая запись обязана нести причину и то, чем она снимается, — иначе через месяц
 * никто не вспомнит, почему оно здесь, и список станет свалкой.
 */
const ACCEPTED = {
  axios: {
    reason: "приходит транзитивно через @coinbase/cdp-sdk (коннектор wagmi 2)",
    clearedBy: "миграция wagmi 2 → 3, hygiene.md п.7",
  },
  ws: {
    reason: "нижняя копия под viem внутри стека wagmi 2",
    clearedBy: "миграция wagmi 2 → 3, hygiene.md п.7",
  },
  // task_208 (2026-10-25): GHSA-mrhx-c7xc-m3w5 закрыт только в zod 4.6.6, у zod 3 исправления нет.
  // zod 3 тянут коннекторы кошельков стека wagmi 2 и валидируют им собственные конфиги в браузере;
  // перевод на zod 4 ломает их API. Остальные имена ниже помечены только из-за этой копии zod
  // (их собственные viem/abitype подняты overrides в package.json).
  zod: { reason: "zod 3 под коннекторами wagmi 2, у ветки 3.x исправления нет", clearedBy: "миграция wagmi 2 → 3, hygiene.md п.7" },
  ...Object.fromEntries(
    [
      "@coinbase/cdp-sdk",
      "@reown/appkit",
      "@reown/appkit-controllers",
      "@reown/appkit-pay",
      "@reown/appkit-scaffold-ui",
      "@reown/appkit-ui",
      "@reown/appkit-utils",
      "@reown/appkit-wallet",
      "@wagmi/connectors",
      "@walletconnect/ethereum-provider",
    ].map((name) => [name, { reason: "уязвим только через zod 3 / axios стека wagmi 2", clearedBy: "миграция wagmi 2 → 3, hygiene.md п.7" }]),
  ),
};

/**
 * Каталоги, у каждого свой lockfile (task_168). До неё гейт смотрел только корень, и critical
 * `proxy-addr` и high `@modelcontextprotocol/sdk` в `insight/` неделю лежали при зелёном пайплайне.
 *
 * `mcp/` — с dev: его бандл собирает `esbuild` из devDependencies, так что в опубликованный пакет
 * уходит в том числе то, что npm считает dev. Корень и `insight/` — только рантайм, как раньше.
 */
const DIRS = [
  { dir: ".", omitDev: true },
  { dir: "insight", omitDev: true },
  { dir: "mcp", omitDev: false },
];

const blocking = [];
const accepted = [];

for (const { dir, omitDev } of DIRS) {
  let report;
  try {
    // `npm audit` завершается ненулевым кодом при наличии уязвимостей — это не ошибка запуска,
    // поэтому вывод берём и из успешного, и из неуспешного случая.
    report = execFileSync("npm", ["audit", ...(omitDev ? ["--omit=dev"] : []), "--json"], { encoding: "utf8", cwd: dir });
  } catch (e) {
    report = e.stdout;
    if (!report) {
      console.error(`audit-gate: не удалось получить отчёт npm audit (${dir})`);
      process.exit(2);
    }
  }

  const vulns = JSON.parse(report).vulnerabilities ?? {};
  for (const [name, v] of Object.entries(vulns)) {
    if (v.severity !== "high" && v.severity !== "critical") continue;
    (ACCEPTED[name] ? accepted : blocking).push({ dir, name, severity: v.severity });
  }
}

for (const { dir, name, severity } of accepted) {
  const a = ACCEPTED[name];
  console.log(`audit-gate: ПРИНЯТО  ${severity.padEnd(8)} ${name} (${dir}) — ${a.reason}; снимется: ${a.clearedBy}`);
}

if (blocking.length === 0) {
  console.log(`audit-gate: непринятых high/critical нет в ${DIRS.map((d) => d.dir).join(", ")} (принято: ${accepted.length})`);
  process.exit(0);
}

console.error("");
for (const { dir, name, severity } of blocking) {
  console.error(`audit-gate: БЛОКИРУЕТ ${severity.padEnd(8)} ${name} (${dir})`);
}
console.error("");
console.error("Разбор: npm audit --omit=dev в указанном каталоге (в mcp/ — без --omit=dev)");
console.error("Если это осознанно принимаемый риск — внести в ACCEPTED в scripts/audit-gate.mjs");
console.error("с причиной и условием снятия, а не понижать порог целиком.");
process.exit(1);
