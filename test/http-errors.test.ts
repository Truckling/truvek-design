import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";

process.env.TRUVEK_API_KEYS = "";
process.env.RATE_LIMIT_PER_MIN = "50";
process.env.TRUST_PROXY = "false";

let server: Server;
let base = "";

beforeAll(async () => {
  const { app } = await import("../src/http.js");
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
afterAll(() => server?.close());

const post = (body: string) =>
  fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body });

describe("request body errors", () => {
  it("answers malformed JSON without logging any of the body", async () => {
    const spies = (["error", "log", "warn"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const marker = "re_BodyMarker" + "Zq81";
    const res = await post(`{"files":[{"content": ${marker}}]}`);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error.code).toBe(-32700);
    expect(JSON.stringify(json)).not.toContain(marker);
    for (const s of spies) {
      expect(JSON.stringify(s.mock.calls)).not.toContain("BodyMarker");
      s.mockRestore();
    }
  });

  it("answers an oversized body with 413 and a clear message", async () => {
    const res = await post(JSON.stringify({ x: "a".repeat(2_200_000) }));
    expect(res.status).toBe(413);
    expect((await res.json()).error.message).toMatch(/over 2 MB/);
  });
});
