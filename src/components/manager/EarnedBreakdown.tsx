import { InfoHint } from "@/components/ui/InfoHint";
import { POSITION_HINTS } from "@/components/manager/positionHints";
import { fmtUsd } from "@/lib/format";

// Из чего сложено «Earned» на этой карточке.
//
// До task_076 те же деньги были названы на карточке пятью именами: «Earned · fact» вверху, «Fees
// earned» в диверж-чарте (то же самое число, другая подпись), «Unclaimed fees» и «Fees collected to
// date» — две его половины, и конец линии «Cumulative fees». Читатель не мог знать, что из этого
// складывается во что. Здесь одно место, где числа сходятся, и оно стоит прямо под тем числом,
// которое объясняет.
//
// Принимает скаляры и строки, а не модель: объект, собранный в теле карточки, выбил бы её из
// компиляции React Compiler (та же причина, что у SplitBar и DivergingBars — см. task_037).

export function EarnedBreakdown({
  unclaimedUsd,
  unclaimedText,
  collectedUsd,
  collectedText,
  collectedKnown,
  silentOps,
  protocolFeeUsd,
  protocolFeeBps,
}: {
  unclaimedUsd: number;
  unclaimedText: string;
  collectedUsd: number;
  /** Собранное в токенах; `undefined`, пока история не загружена. */
  collectedText?: string;
  /** Ответил ли индекс. Пока нет — в строке прочерк: «не знаем» здесь не то же самое, что «ноль». */
  collectedKnown: boolean;
  /** Операции, реализовавшие комиссии молча. Ноль — строки «compounded» нет вовсе. */
  silentOps: number;
  protocolFeeUsd: number;
  protocolFeeBps: number;
}) {
  const pct = protocolFeeBps / 100;
  const rows: { label: string; detail?: string; usd: string; muted?: boolean }[] = [
    { label: "Unclaimed", detail: unclaimedText, usd: fmtUsd(unclaimedUsd) },
    collectedKnown
      ? { label: "Collected", detail: collectedText, usd: fmtUsd(collectedUsd) }
      : { label: "Collected", detail: "history not loaded", usd: "—", muted: true },
  ];
  if (silentOps > 0) {
    // Сумма этих комиссий не записана нигде, поэтому в колонке денег стоит прочерк, а не ноль: ноль
    // здесь читался бы как «столько и было», тогда как на боевом менеджере скрытого оказалось больше,
    // чем показанного. Это же и есть смысл знака «≥» у числа выше.
    rows.push({
      label: "Compounded",
      detail: `amount not recorded · ${silentOps} operation${silentOps === 1 ? "" : "s"}`,
      usd: "—",
      muted: true,
    });
  }
  if (protocolFeeBps > 0) {
    rows.push({
      label: `Protocol fee (${Number.isInteger(pct) ? pct : pct.toFixed(2)}%)`,
      usd: `−${fmtUsd(protocolFeeUsd)}`,
      muted: true,
    });
  }

  return (
    <div className="mt-4 rounded-[12px] border border-line bg-bg px-4 py-3.5">
      <div className="mb-2 flex items-center gap-1.5 text-[11px] text-tx3">
        Earned — what it is made of
        <InfoHint label="Earned — what it is made of" text={POSITION_HINTS.earnedBreakdown} />
      </div>
      <dl className="space-y-1.5">
        {rows.map((r) => (
          <div key={r.label} className="flex items-baseline gap-3 text-[11.5px]">
            <dt className={`shrink-0 ${r.muted ? "text-tx3" : "text-tx2"}`}>{r.label}</dt>
            {r.detail && <span className="num min-w-0 flex-1 truncate text-right text-tx3">{r.detail}</span>}
            <dd className={`num ml-auto shrink-0 tabular-nums ${r.muted ? "text-tx3" : "text-tx2"}`}>{r.usd}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
