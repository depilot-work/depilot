#!/usr/bin/env node
// Ворота безопасности зависимостей для CI: падает на high/critical в рантайме, кроме явно принятых.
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
};

let report;
try {
  // `npm audit` завершается ненулевым кодом при наличии уязвимостей — это не ошибка запуска,
  // поэтому вывод берём и из успешного, и из неуспешного случая.
  report = execFileSync("npm", ["audit", "--omit=dev", "--json"], { encoding: "utf8" });
} catch (e) {
  report = e.stdout;
  if (!report) {
    console.error("audit-gate: не удалось получить отчёт npm audit");
    process.exit(2);
  }
}

const vulns = JSON.parse(report).vulnerabilities ?? {};
const blocking = [];
const accepted = [];

for (const [name, v] of Object.entries(vulns)) {
  if (v.severity !== "high" && v.severity !== "critical") continue;
  (ACCEPTED[name] ? accepted : blocking).push({ name, severity: v.severity });
}

for (const { name, severity } of accepted) {
  const a = ACCEPTED[name];
  console.log(`audit-gate: ПРИНЯТО  ${severity.padEnd(8)} ${name} — ${a.reason}; снимется: ${a.clearedBy}`);
}

if (blocking.length === 0) {
  console.log(`audit-gate: непринятых high/critical в рантайме нет (принято: ${accepted.length})`);
  process.exit(0);
}

console.error("");
for (const { name, severity } of blocking) {
  console.error(`audit-gate: БЛОКИРУЕТ ${severity.padEnd(8)} ${name}`);
}
console.error("");
console.error("Разбор: npm audit --omit=dev");
console.error("Если это осознанно принимаемый риск — внести в ACCEPTED в scripts/audit-gate.mjs");
console.error("с причиной и условием снятия, а не понижать порог целиком.");
process.exit(1);
