import { afterEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { RESULT_COLLAPSED_KEY } from "@/lib/resultCollapsed";
import { ManagerResult } from "./ManagerResult";

// The rows of manager 42161/0x5bad…8918 on 2026-12-23 (task_300).
const rows = { invested: 2216.45, now: 1421.6, result: -794.85, market: -704.45, vsHold: -90.4, fees: 101.69, feesLowerBound: false, il: -93.94, other: -98.15 };

describe("ManagerResult", () => {
  it("prints every row in whole cents, so the reader can add them up", () => {
    render(<ManagerResult result={{ state: "ready", rows }} />);
    expect(screen.getByTestId("result-invested")).toHaveTextContent("$2,216.45");
    expect(screen.getByTestId("result-now")).toHaveTextContent("$1,421.60");
    expect(screen.getByTestId("result-total")).toHaveTextContent("−$794.85");
    expect(screen.getByTestId("result-market")).toHaveTextContent("−$704.45");
    expect(screen.getByTestId("result-vs-hold")).toHaveTextContent("−$90.40");
    expect(screen.getByTestId("result-fees")).toHaveTextContent("+$101.69");
    expect(screen.getByTestId("result-il")).toHaveTextContent("−$93.94");
    expect(screen.getByTestId("result-other")).toHaveTextContent("−$98.15");
    expect(screen.getByText(/Behind what was put in by \$794\.85/)).toBeInTheDocument();
  });

  it("marks fees that are a lower bound", () => {
    render(<ManagerResult result={{ state: "ready", rows: { ...rows, feesLowerBound: true } }} />);
    expect(screen.getByTestId("result-fees")).toHaveTextContent("≥ +$101.69");
  });

  it("gives one line instead of rows when the result cannot be told", () => {
    render(<ManagerResult result={{ state: "unavailable", reason: "no price history for eUSD, TEL" }} />);
    expect(screen.getByTestId("manager-result-reason")).toHaveTextContent("Not available: no price history for eUSD, TEL.");
    expect(screen.queryByTestId("result-total")).toBeNull();
  });

  it("draws nothing for a manager nobody deposited to", () => {
    const { container } = render(<ManagerResult result={{ state: "empty" }} />);
    expect(container).toBeEmptyDOMElement();
  });

  describe("folding (task_325)", () => {
    afterEach(() => window.localStorage.removeItem(RESULT_COLLAPSED_KEY));

    it("folds to the title and the total by the arrow, and remembers it", () => {
      const { unmount } = render(<ManagerResult result={{ state: "ready", rows }} />);
      const toggle = screen.getByTestId("manager-result-toggle");
      expect(toggle).toHaveAttribute("aria-expanded", "true");
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute("aria-expanded", "false");
      expect(screen.getByTestId("result-invested")).not.toBeVisible();
      expect(screen.getByTestId("result-total-folded")).toHaveTextContent("−$794.85");
      expect(window.localStorage.getItem(RESULT_COLLAPSED_KEY)).toBe("1");
      unmount();
      render(<ManagerResult result={{ state: "ready", rows }} />);
      expect(screen.getByTestId("manager-result-toggle")).toHaveAttribute("aria-expanded", "false");
    });

    it("opens again by the same arrow", () => {
      window.localStorage.setItem(RESULT_COLLAPSED_KEY, "1");
      render(<ManagerResult result={{ state: "ready", rows }} />);
      fireEvent.click(screen.getByTestId("manager-result-toggle"));
      expect(screen.getByTestId("result-invested")).toBeVisible();
      expect(screen.queryByTestId("result-total-folded")).toBeNull();
      expect(window.localStorage.getItem(RESULT_COLLAPSED_KEY)).toBeNull();
    });
  });
});
