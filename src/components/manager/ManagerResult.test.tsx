import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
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
});
