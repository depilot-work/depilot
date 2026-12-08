import { afterEach, describe, expect, it } from "vitest";
import { GET } from "./route";

describe("/.well-known/openai-apps-challenge (task_284)", () => {
  afterEach(() => {
    delete process.env.OPENAI_APPS_CHALLENGE;
  });

  it("is a 404 while no token is configured", async () => {
    const res = GET();
    expect(res.status).toBe(404);
  });

  it("serves the configured token as plain text", async () => {
    process.env.OPENAI_APPS_CHALLENGE = "  tok_123  ";
    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/plain/);
    expect(await res.text()).toBe("tok_123");
  });
});
