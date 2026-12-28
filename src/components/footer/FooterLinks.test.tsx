import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { APP_URL, SITE_URL } from "@config/app";
import { Footer } from "@/components/Footer";

// RelayerFooter fetches after paint; the links are what this test is about.
vi.mock("@/components/footer/RelayerFooter", () => ({ RelayerFooter: () => null }));

// One footer serves both depilot.work and app.depilot.work (task_324): links to the site's pages and
// anchors must carry the site origin, or on the app host they point at sections that do not exist there.
describe("Footer links across hosts", () => {
  const nav = () => within(screen.getByRole("navigation", { name: "Footer" }));

  it("points the site's anchors and pages at SITE_URL", () => {
    render(<Footer />);
    const expected: Record<string, string> = {
      "Stable & Volatile": "/#managers",
      "How it works": "/#how-it-works",
      Networks: "/#chains",
      "Fees & security": "/#fees",
      FAQ: "/#faq",
      Strategies: "/strategies",
      "AI agents": "/agents",
      Privacy: "/privacy",
      Terms: "/terms",
    };
    for (const [name, path] of Object.entries(expected)) {
      const href = nav().getByRole("link", { name }).getAttribute("href") ?? "";
      expect(href.startsWith(SITE_URL)).toBe(true);
      expect(href).toBe(`${SITE_URL}${path}`);
    }
  });

  it("keeps Home on the current host and sends App to APP_URL", () => {
    render(<Footer />);
    expect(nav().getByRole("link", { name: "Home" }).getAttribute("href")).toBe("/");
    expect(nav().getByRole("link", { name: "App" }).getAttribute("href")?.startsWith(APP_URL)).toBe(true);
  });
});
