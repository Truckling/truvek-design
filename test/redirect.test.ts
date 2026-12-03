import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { request, type Server } from "node:http";

// Its own file so it gets a fresh rate limit bucket and module state.
process.env.TRUVEK_API_KEYS = "";
process.env.RATE_LIMIT_PER_MIN = "100";
process.env.TRUST_PROXY = "false";
delete process.env.MCP_REDIRECT_HOST;

let server: Server;
let port = 0;

beforeAll(async () => {
  const { app } = await import("../src/http.js");
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const addr = server.address();
  port = typeof addr === "object" && addr ? addr.port : 0;
});
afterAll(() => server?.close());

// fetch() will not let a test set Host, so use node:http directly.
function post(host: string): Promise<{ status: number; location?: string }> {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path: "/mcp", method: "POST", headers: { host, "content-type": "application/json", accept: "application/json, text/event-stream", "content-length": Buffer.byteLength(body) } },
      (res) => {
        res.resume();
        res.on("end", () => resolve({ status: res.statusCode ?? 0, location: res.headers.location }));
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

describe("design.truvek.io/mcp moves to truvek.io/design/mcp", () => {
  it("answers the public host with a 308 that keeps the POST", async () => {
    const res = await post("design.truvek.io");
    expect(res.status).toBe(308);
    expect(res.location).toBe("https://truvek.io/design/mcp");
  });

  it("matches the host without its port and in any case", async () => {
    expect((await post("Design.Truvek.io:443")).status).toBe(308);
  });

  it("still serves the relay from truvek.io over the private network, so there is no loop", async () => {
    const res = await post("truvek-design.railway.internal:8787");
    expect(res.status).toBe(200);
  });
});
