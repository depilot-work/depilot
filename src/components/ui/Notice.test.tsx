import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { Notice } from "./Notice";

describe("Notice", () => {
  it("renders title + children", () => {
    render(
      <Notice title="Heads up">
        body copy
      </Notice>,
    );
    expect(screen.getByText("Heads up")).toBeInTheDocument();
    expect(screen.getByText("body copy")).toBeInTheDocument();
  });

  it("applies the danger tone styling", () => {
    const { container } = render(<Notice tone="danger">bad</Notice>);
    expect((container.firstChild as HTMLElement).className).toContain("255,122,122");
  });

  it("renders an action node", () => {
    render(<Notice action={<button>Retry</button>}>x</Notice>);
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });
});
