import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { ManagerResult } from "./ManagerResult";

// Arbitrum 0xcd30…477b (task_325): $24.49 in, $24.95 out, nothing left.
const rows = { invested: -0.46, now: 0, result: 0.46, market: 0, vsHold: 0.46, fees: 0, feesLowerBound: false, il: 0, other: 0.46 };

describe("ManagerResult when more was withdrawn than deposited (task_325)", () => {
  it("prints the net deposit with its minus", () => {
    render(<ManagerResult result={{ state: "ready", rows }} />);
    expect(screen.getByTestId("result-invested")).toHaveTextContent("−$0.46");
    expect(screen.getByTestId("result-now")).toHaveTextContent("$0.00");
    expect(screen.getByTestId("result-total")).toHaveTextContent("+$0.46");
  });

  it("keeps a positive net deposit without a plus", () => {
    render(<ManagerResult result={{ state: "ready", rows: { ...rows, invested: 24.49 } }} />);
    const cell = screen.getByTestId("result-invested");
    expect(cell).toHaveTextContent("$24.49");
    expect(cell.textContent).not.toMatch(/[+−]\$24\.49/);
  });
});
