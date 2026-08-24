import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { EarnedBreakdown } from "./EarnedBreakdown";

// Разбор существует, чтобы число вверху карточки перестало быть утверждением без опоры. Значит
// тесты здесь про то, чего он НЕ должен говорить: «ноль» вместо «не знаем» и «ноль» вместо
// «записано нигде».

const base = {
  unclaimedUsd: 3,
  unclaimedText: "1.0 A + 2.0 B",
  collectedUsd: 7,
  collectedText: "3.0 A + 4.0 B",
  collectedKnown: true,
  silentOps: 0,
  protocolFeeUsd: 1,
  protocolFeeBps: 1_000,
};

const rowValue = (label: string) =>
  screen.getByText(label).parentElement?.querySelector("dd")?.textContent;

describe("EarnedBreakdown", () => {
  it("показывает обе половины и вычет", () => {
    render(<EarnedBreakdown {...base} />);
    expect(rowValue("Unclaimed")).toBe("$3.00");
    expect(rowValue("Collected")).toBe("$7.00");
    expect(rowValue("Protocol fee (10%)")).toBe("−$1.00");
  });

  it("история не загружена — прочерк, а не ноль", () => {
    render(<EarnedBreakdown {...base} collectedKnown={false} collectedUsd={0} collectedText={undefined} />);
    expect(rowValue("Collected")).toBe("—");
    expect(screen.getByText("history not loaded")).toBeInTheDocument();
  });

  it("молчаливые операции названы отдельной строкой без суммы", () => {
    // Ноль в этой строке читался бы как «столько и было», тогда как на боевом менеджере скрытого
    // оказалось больше, чем показанного.
    render(<EarnedBreakdown {...base} silentOps={3} />);
    expect(rowValue("Compounded")).toBe("—");
    expect(screen.getByText(/3 operations/)).toBeInTheDocument();
  });

  it("без молчаливых операций строки «compounded» нет вовсе", () => {
    render(<EarnedBreakdown {...base} />);
    expect(screen.queryByText("Compounded")).not.toBeInTheDocument();
  });

  it("единственная операция названа в единственном числе", () => {
    render(<EarnedBreakdown {...base} silentOps={1} />);
    expect(screen.getByText(/1 operation$/)).toBeInTheDocument();
  });

  it("нулевая ставка не рисует строку вычета", () => {
    render(<EarnedBreakdown {...base} protocolFeeBps={0} protocolFeeUsd={0} />);
    expect(screen.queryByText(/Protocol fee/)).not.toBeInTheDocument();
  });

  it("дробная ставка печатается без потери точности", () => {
    render(<EarnedBreakdown {...base} protocolFeeBps={1_250} />);
    expect(screen.getByText("Protocol fee (12.50%)")).toBeInTheDocument();
  });
});
