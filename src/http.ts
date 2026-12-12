import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { NextFunction, Request, Response } from "express";
import { createHash, timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";
import { createServer, VERSION } from "./server.js";

/**
 * Remote MCP endpoint (Streamable HTTP, stateless).
 * Security baseline: keys only from env, hashed constant-time comparison,
 * per-key/IP rate limiting, body size cap, no secrets in responses.
 */
const PORT = Number(process.env.PORT ?? 8787);
const KEY_HASHES = (process.env.TRUVEK_API_KEYS ?? "")
  .split(",")
  .map((k) => k.trim())
  .filter(Boolean)
  .map((k) => createHash("sha256").update(k).digest());
const RATE_PER_MIN = Number(process.env.RATE_LIMIT_PER_MIN ?? 120);
// Public requests to this host's /mcp get a 308 to the canonical address on truvek.io, which
// relays back here over Railway's private network (a different Host), so there is no loop.
// Set MCP_REDIRECT_HOST to an empty string to switch the redirect off.
const REDIRECT_HOST = (process.env.MCP_REDIRECT_HOST ?? "design.truvek.io").toLowerCase();
export const CANONICAL_MCP = "https://truvek.io/design/mcp";

function keyOk(token: string) {
  const h = createHash("sha256").update(token).digest();
  return KEY_HASHES.some((k) => timingSafeEqual(k, h));
}

const buckets = new Map<string, { n: number; reset: number }>();
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (b.reset < now) buckets.delete(k);
}, 60_000).unref();

// Behind Railway's edge every request arrives from an edge address. Railway overwrites
// X-Real-IP with the caller's address on every public request, replacing any copy the caller
// sent (checked 28 Nov 2026). The right-most X-Forwarded-For entry is one of many edge
// addresses, so keying on it (Express "trust proxy") split each caller across many buckets.
// Over Railway's private network the only caller is Truvek's combined endpoint, which sets
// X-Real-IP to its own caller's address. Railway sets RAILWAY_ENVIRONMENT; TRUST_PROXY overrides.
const trustProxy = (process.env.TRUST_PROXY ?? (process.env.RAILWAY_ENVIRONMENT ? "true" : "false")) === "true";

export function clientIp(req: Pick<Request, "header" | "socket">, trust = trustProxy): string {
  const real = trust ? req.header("x-real-ip")?.trim() : undefined;
  return real || req.socket?.remoteAddress || "unknown";
}

function rateLimit(req: Request, res: Response, next: NextFunction) {
  // Only a key that is actually valid gets its own bucket. Otherwise a caller could send a
  // different made-up token on every request and never hit the per-IP limit.
  const token = /^Bearer\s+(.+)$/i.exec(req.header("authorization") ?? "")?.[1];
  const id = token && KEY_HASHES.length && keyOk(token) ? "k:" + createHash("sha256").update(token).digest("hex").slice(0, 16) : "ip:" + clientIp(req);
  const now = Date.now();
  const b = buckets.get(id) ?? { n: 0, reset: now + 60_000 };
  if (b.reset < now) {
    b.n = 0;
    b.reset = now + 60_000;
  }
  b.n++;
  buckets.set(id, b);
  res.setHeader("RateLimit-Limit", String(RATE_PER_MIN));
  res.setHeader("RateLimit-Remaining", String(Math.max(0, RATE_PER_MIN - b.n)));
  if (b.n > RATE_PER_MIN) {
    res.status(429).json({ error: "rate_limited", retry_after_seconds: Math.ceil((b.reset - now) / 1000) });
    return;
  }
  next();
}

function auth(req: Request, res: Response, next: NextFunction) {
  if (!KEY_HASHES.length) return next(); // open mode: free tier, lower rate limit
  const m = /^Bearer\s+(.+)$/i.exec(req.header("authorization") ?? "");
  if (!m || !keyOk(m[1])) {
    res.status(401).json({ error: "unauthorised", hint: "Send Authorization: Bearer <TRUVEK_API_KEY>." });
    return;
  }
  next();
}

export const app = express();
app.disable("x-powered-by");
// Client IPs come from clientIp() above, not Express's req.ip.
app.set("trust proxy", false);
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});
// Every path is rate limited per IP (or per valid key), before the body is parsed.
app.use(rateLimit);
// 308 keeps the method and body, so a POST from an existing install is replayed at the new address.
app.all("/mcp", (req, res, next) => {
  const host = (req.header("host") ?? "").split(":")[0].toLowerCase();
  if (REDIRECT_HOST && host === REDIRECT_HOST) {
    res.redirect(308, CANONICAL_MCP);
    return;
  }
  next();
});
app.use(express.json({ limit: "2mb" }));
// Express's default handler prints the error stack, and a JSON parse error quotes part of the body.
// Bodies can hold keys (deliver_scan_comms_code) or customer copy, so body errors are answered here
// and never logged.
app.use((err: { status?: number; type?: string }, _req: Request, res: Response, next: NextFunction) => {
  if (!err?.type) return next(err);
  const tooLarge = err.type === "entity.too.large";
  res.status(tooLarge ? 413 : 400).json({
    jsonrpc: "2.0",
    error: { code: tooLarge ? -32600 : -32700, message: tooLarge ? "Request body over 2 MB. Send fewer or smaller files per call." : "Parse error: the request body is not valid JSON." },
    id: null,
  });
});

app.get("/healthz", (_req, res) => {
  res.json({ ok: true, name: "truvek-design", version: VERSION });
});

app.post("/mcp", auth, async (req, res) => {
  const server = createServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch {
    if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
  }
});

app.all("/mcp", (_req, res) => {
  res.status(405).setHeader("Allow", "POST").json({ error: "method_not_allowed" });
});

// Listen only when run directly (node dist/http.js), so tests can import the app.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  app.listen(PORT, () => {
    console.log(`truvek-design ${VERSION} listening on :${PORT} (${KEY_HASHES.length ? "API key required" : "open mode"}, ${RATE_PER_MIN}/min)`);
  });
}
