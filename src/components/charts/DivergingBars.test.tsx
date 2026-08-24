import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { DivergingBars } from "./DivergingBars";

// Столбики этого чарта — иллюстрация, а утверждение — строка «Net: ahead by …» под ними. Тесты здесь
// про утверждение: когда стороны несопоставимы, оно обязано исчезнуть, а не смягчиться.
//
// Несопоставимость реальна и измерена: комиссии, вложенные обратно в позицию рецентром или
// реинвестом, нигде не записаны, поэтому они отсутствуют на стороне комиссий и — так как входная
// корзина заморожена на открытии — засчитаны как выигрыш на стороне дивергенции. Одни и те же
// деньги вычтены слева и прибавлены справа, значит вердикт ошибается на удвоенную сумму.

const base = { title: "Fees vs impermanent loss", feesUsd: 12, ilUsd: -4, note: "excludes gas" };

describe("DivergingBars", () => {
  it("выносит вердикт, когда стороны полные", () => {
    render(<DivergingBars {...base} />);
    expect(screen.getByText(/Net: ahead by/)).toBeInTheDocument();
  });

  it("в режиме оговорки вердикта нет вовсе", () => {
    render(<DivergingBars {...base} unattributed="Sides not comparable: fees folded back in." />);
    expect(screen.queryByText(/Net:/)).not.toBeInTheDocument();
    expect(screen.getByText("Sides not comparable: fees folded back in.")).toBeInTheDocument();
  });

  it("оговорка не отменяет саму оговорку про газ", () => {
    render(<DivergingBars {...base} unattributed="not comparable" />);
    expect(screen.getByText(/excludes gas/)).toBeInTheDocument();
  });

  it("сторона комиссий подписана так же, как число вверху карточки", () => {
    // «Fees earned» рядом с «Earned · fact» читалось как второе измерение, хотя это одна переменная.
    render(<DivergingBars {...base} />);
    expect(screen.getByText("Earned")).toBeInTheDocument();
    expect(screen.queryByText("Fees earned")).not.toBeInTheDocument();
  });
});
