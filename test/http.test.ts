import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Server } from "node:http";

// Open mode with a small limit so the test can reach it quickly.
process.env.TRUVEK_API_KEYS = "";
process.env.RATE_LIMIT_PER_MIN = "3";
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

const mcpHeaders = { "content-type": "application/json", accept: "application/json, text/event-stream" };
const listTools = (extra: Record<string, string> = {}) =>
  fetch(`${base}/mcp`, { method: "POST", headers: { ...mcpHeaders, ...extra }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });

describe("client IP behind Railway's edge", () => {
  const req = (headers: Record<string, string>, remote = "100.64.0.3") => ({
    header: (n: string) => headers[n.toLowerCase()],
    socket: { remoteAddress: remote },
  }) as never;

  it("keys on X-Real-IP, not the changing edge address in X-Forwarded-For", async () => {
    const { clientIp } = await import("../src/http.js");
    const a = clientIp(req({ "x-real-ip": "5.5.5.5", "x-forwarded-for": "5.5.5.5, 152.233.0.97" }), true);
    const b = clientIp(req({ "x-real-ip": "5.5.5.5", "x-forwarded-for": "5.5.5.5, 152.233.0.98" }, "100.64.0.4"), true);
    expect(a).toBe("5.5.5.5");
    expect(b).toBe(a);
  });

  it("ignores forwarding headers when not behind a trusted proxy", async () => {
    const { clientIp } = await import("../src/http.js");
    expect(clientIp(req({ "x-real-ip": "1.1.1.1" }, "4.4.4.4"), false)).toBe("4.4.4.4");
  });
});

describe("remote endpoint", () => {
  it("serves /healthz", async () => {
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  it("lists all eight tools over Streamable HTTP", async () => {
    const res = await listTools();
    expect(res.status).toBe(200);
    const text = await res.text();
    for (const name of ["design_get_guide", "design_get_schema", "design_extract_brand", "design_compile", "design_lint", "design_autofix", "design_explain_rule", "deliver_send_requirements"]) {
      expect(text).toContain(`"${name}"`);
    }
  });

  it("rate limits every path by IP, and made-up bearer tokens do not get a fresh bucket", async () => {
    // /healthz and one tools/list were used above, which fills 2 of the limit of 3.
    await listTools();
    const faked = await listTools({ authorization: `Bearer made-up-${Math.random()}` });
    expect(faked.status).toBe(429);
    expect((await faked.json()).retry_after_seconds).toBeGreaterThan(0);
    expect((await fetch(`${base}/healthz`)).status).toBe(429);
  });
});
