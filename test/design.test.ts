import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { autofix } from "../src/autofix.js";
import { compile } from "../src/compile.js";
import { lint } from "../src/lint/index.js";
import { DIALECTS } from "../src/schema.js";
import { createServer } from "../src/server.js";

const layout = JSON.parse(readFileSync(new URL("../examples/promo-from-screenshot.json", import.meta.url), "utf8"));
const novice = readFileSync(new URL("./fixtures/ai-generated.html", import.meta.url), "utf8");

describe("compile", () => {
  for (const d of DIALECTS) {
    it(`produces lint-clean HTML for ${d}`, () => {
      const r = compile(layout, d);
      const report = lint(r.html, { stage: "template" });
      expect(report.counts.error, JSON.stringify(report.findings, null, 1)).toBe(0);
      expect(r.size_bytes).toBeLessThan(40 * 1024);
      expect(r.text).toMatch(/Coastline Goods Pty Ltd/);
    });
  }

  it("lets column-filling images go full width on mobile, but not the logo", () => {
    const { html } = compile(layout, "app");
    expect(html).toContain(".tv-fill{max-width:100%!important;}");
    const fills = html.match(/<img[^>]*class="tv-img tv-fill"[^>]*>/g) ?? [];
    expect(fills.length).toBe(2);
    expect(fills.every((t) => /alt="(Sand linen shirt|Navy cotton shorts)"/.test(t))).toBe(true);
    expect(html).toMatch(/<img[^>]*alt="Coastline Goods"[^>]*class="tv-img"/);
  });

  it("wraps long unbroken words instead of widening the email", () => {
    expect(compile(layout, "app").html).toMatch(/class="tv-container"[^>]*word-break:break-word;overflow-wrap:break-word;/);
  });

  it("emits Outlook VML buttons and ghost tables", () => {
    const { html } = compile(layout, "braze");
    expect(html).toMatch(/v:roundrect/);
    expect(html).toMatch(/<!--\[if mso\]><table role="presentation" width="600"/);
    expect(html).toContain("{{${set_user_to_unsubscribed_url}}}");
  });

  it("uses Klaviyo's URL-only unsubscribe tag", () => {
    expect(compile(layout, "klaviyo").html).toContain("{% unsubscribe_link %}");
    // Shopify: raw URL variable in href, never unsubscribe_link
    const shopify = compile(layout, "shopify").html;
    expect(shopify).toMatch(/href="\{\{ unsubscribe_url \}\}"/);
    expect(shopify).not.toMatch(/href="\{\{ unsubscribe_link \}\}"/);
  });

  it("refuses marketing email without a footer", () => {
    const l = { ...layout, sections: layout.sections.filter((s: { type: string }) => s.type !== "footer") };
    expect(() => compile(l, "app")).toThrow(/footer/);
  });

  it("refuses data: URIs, SVGs and relative links", () => {
    const withImg = (src: string) => ({ ...layout, sections: [{ type: "image", image: { src, alt: "x", width: 100 } }, ...layout.sections] });
    expect(() => compile(withImg("data:image/png;base64,AAA"), "app")).toThrow(/data: URI/);
    expect(() => compile(withImg("https://x.com/logo.svg"), "app")).toThrow(/SVG/);
    const rel = { ...layout, sections: [{ type: "button", button: { label: "Go", href: "/orders" } }, ...layout.sections] };
    expect(() => compile(rel, "app")).toThrow(/absolute/);
  });

  it("escapes HTML in copy", () => {
    const l = { ...layout, sections: [{ type: "text", body: "<script>alert(1)</script> & **bold**" }, ...layout.sections] };
    const { html } = compile(l, "app");
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("<strong>bold</strong>");
  });
});

describe("render module (app dialect)", async () => {
  const r = compile(layout, "app");
  const dir = mkdtempSync(join(tmpdir(), "tv-"));
  const file = join(dir, "email.ts");
  writeFileSync(file, r.render_module!);
  const mod = await import(pathToFileURL(file).href);

  it("escapes customer data and applies fallbacks", () => {
    const out = mod.render({ first_name: '<img src=x onerror=alert(1)>', unsubscribe_url: "https://example.com/u/abc", subscriber_id: "42" });
    expect(out.html).not.toContain("<img src=x");
    expect(out.html).toContain("&lt;img src=x");
    const fb = mod.render({ unsubscribe_url: "https://example.com/u/abc", subscriber_id: "42" });
    expect(fb.html).toContain("Made for long days, friend");
    expect(fb.subject).toBe("Hey, your summer edit is here");
  });

  it("refuses to render marketing without unsubscribe_url", () => {
    expect(() => mod.render({ first_name: "Sam", subscriber_id: "1" })).toThrow(/unsubscribe_url/);
  });

  it("refuses unsafe link values and leaked JS values", () => {
    expect(() => mod.render({ unsubscribe_url: "javascript:alert(1)", subscriber_id: "1" })).toThrow(/link/);
    expect(() => mod.render({ first_name: "undefined", unsubscribe_url: "https://e.com/u", subscriber_id: "1" })).toThrow(/undefined/);
  });

  it("rendered output passes stage=rendered lint", () => {
    const out = mod.render({ first_name: "Sam", unsubscribe_url: "https://example.com/u/abc", subscriber_id: "42" });
    const rep = lint(out.html, { stage: "rendered" });
    expect(rep.counts.error, JSON.stringify(rep.findings, null, 1)).toBe(0);
  });
});

describe("lint on AI-generated email", () => {
  const rep = lint(novice);
  const ids = rep.findings.map((f) => f.rule);
  it("catches the classic code-gen failures", () => {
    for (const id of [
      "css-flex-grid",
      "inline-svg",
      "img-data-uri",
      "unrendered-template-literal",
      "leaked-js-value",
      "link-relative-or-local",
      "missing-unsubscribe",
      "script-tag",
      "low-contrast",
      "css-variables",
    ]) expect(ids).toContain(id);
    expect(rep.pass).toBe(false);
  });
  it("explains each finding", () => {
    for (const f of rep.findings) {
      expect(f.why).toBeTruthy();
      expect(f.fix).toBeTruthy();
    }
  });
  it("flags preview deploy links", () => {
    expect(rep.findings.find((f) => f.rule === "link-relative-or-local")!.count).toBeGreaterThanOrEqual(2);
  });
  it("flags unrendered merge tags at render stage", () => {
    expect(lint("<!DOCTYPE html><html lang=en><body><p>Hi {{first_name}}</p></body></html>", { stage: "rendered", kind: "transactional" }).findings.map((f) => f.rule)).toContain("unrendered-merge-tag");
  });
});

describe("false positives seen in real sent email", () => {
  const rules = (body: string, head = "") =>
    lint(`<!DOCTYPE html><html lang="en"><head>${head}</head><body>${body}<p>Acme Pty Ltd, 1 George Street, Brisbane QLD 4000</p></body></html>`, { stage: "rendered", kind: "marketing" }).findings.map((f) => f.rule);

  it("accepts an unsubscribe link whose sentence carries the word", () => {
    expect(rules('<p>Click <a href="https://x.example/u/1">here</a> to unsubscribe.</p>')).not.toContain("missing-unsubscribe");
    expect(rules('<p><a href="https://x.example/p/1">Update your preferences</a></p>')).not.toContain("missing-unsubscribe");
    expect(rules('<p><a href="https://x.example/p/1">Update your\n   preferences</a></p>')).not.toContain("missing-unsubscribe");
    expect(rules(`<table><tr><td>${"Terms and conditions apply. ".repeat(20)}<a href="https://x.example/p/1">Click here</a> to unsubscribe.</td></tr></table>`)).not.toContain("missing-unsubscribe");
    expect(rules('<a href="https://x.example/u/1"><img src="https://x.example/u.png" alt="Unsubscribe" width="80" height="24"></a>')).not.toContain("missing-unsubscribe");
  });
  it("still flags an email with no unsubscribe at all", () => {
    expect(rules('<p><a href="https://x.example/shop">Shop now</a></p>')).toContain("missing-unsubscribe");
  });
  it("allows JSON-LD but still flags real scripts", () => {
    const ld = '<script type="application/ld+json">{"@context":"http://schema.org"}</script>';
    expect(rules("<p>Hi</p>", ld)).not.toContain("script-tag");
    expect(rules("<p>Hi</p>", "<script>alert(1)</script>")).toContain("script-tag");
    expect(autofix(`<html><head>${ld}<script>x()</script></head><body></body></html>`).html).toContain("application/ld+json");
  });
  it("ignores empty hidden positioned blocks but flags positioned content", () => {
    expect(rules('<div style="position:absolute;left:-9999px;top:-9999px"><img src="https://x.example/t.gif" width="1" height="1" alt=""></div>')).not.toContain("css-position");
    expect(rules('<div style="position:absolute;top:0">50% off</div>')).toContain("css-position");
  });
  it("allows web font stylesheets but flags other linked CSS", () => {
    expect(rules("<p>Hi</p>", '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Lato">')).not.toContain("external-stylesheet");
    expect(rules("<p>Hi</p>", '<link rel="stylesheet" href="https://cdn.example.com/email.css">')).toContain("external-stylesheet");
    expect(rules("<p>Hi</p>", '<link rel="stylesheet" href="https://cdn.example.com/ea/fonts/stylesheet.css">')).not.toContain("external-stylesheet");
    expect(rules("<p>Hi</p>", '<link rel="stylesheet" href="http://cdn.example.com/fonts/x.css">')).toContain("external-stylesheet");
    expect(rules("<p>Hi</p>", '<link rel="stylesheet" href="https://cdn.example.com/styles/main.css?fonts/x">')).toContain("external-stylesheet");
  });
});

describe("autofix", () => {
  it("fixes mechanical issues and reports the rest", () => {
    const r = autofix(novice, { lang: "en-AU", title: "Welcome" });
    expect(r.html).toMatch(/^<!DOCTYPE html>/);
    expect(r.html).toContain('lang="en-AU"');
    expect(r.html).not.toContain("<script>");
    const remaining = r.remaining.findings.map((f) => f.rule);
    expect(remaining).not.toContain("missing-doctype");
    expect(remaining).not.toContain("script-tag");
    expect(remaining).toContain("css-flex-grid");
  });
});

describe("MCP server", () => {
  it("lists tools and compiles over the protocol", async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const server = createServer();
    await server.connect(a);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(b);
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).toEqual(
      expect.arrayContaining(["design_get_guide", "design_get_schema", "design_compile", "design_lint", "design_autofix", "design_explain_rule", "design_extract_brand", "deliver_send_requirements"]),
    );
    const res = await client.callTool({ name: "design_compile", arguments: { layout, dialect: "sfmc", include_html: false, verbosity: "compact" } });
    const sc = res.structuredContent as { lint: { pass: boolean }; size_bytes: number };
    expect(sc.lint.pass).toBe(true);
    const bad = await client.callTool({ name: "design_compile", arguments: { layout: { meta: {}, sections: [] } } });
    expect(bad.isError).toBe(true);
    const schema = await client.callTool({ name: "design_get_schema", arguments: {} });
    expect(JSON.stringify(schema.structuredContent)).toContain("product_grid");
    const req = await client.callTool({ name: "deliver_send_requirements", arguments: { provider: "resend" } });
    expect(JSON.stringify(req.structuredContent)).toContain("List-Unsubscribe-Post");
  });
});

describe("standard response envelope", () => {
  const call = async (name: string, args: Record<string, unknown>) => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const server = createServer();
    await server.connect(a);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(b);
    const res = await client.callTool({ name, arguments: args });
    return JSON.parse((res.content as { text: string }[])[0].text);
  };

  it("every tool returns verdict, findings and next_tool", async () => {
    const calls: [string, Record<string, unknown>][] = [
      ["design_get_guide", { topic: "outlook" }],
      ["design_get_schema", {}],
      ["design_compile", { layout, include_html: false }],
      ["design_lint", { html: novice }],
      ["design_autofix", { html: novice }],
      ["design_explain_rule", { rule_id: "css-flex-grid" }],
      ["design_explain_rule", { rule_id: "no-such-rule" }],
      ["deliver_send_requirements", { provider: "resend" }],
    ];
    for (const [name, args] of calls) {
      const body = await call(name, args);
      expect(["pass", "review", "block", "info"], name).toContain(body.verdict);
      expect(Array.isArray(body.findings), name).toBe(true);
      expect(body, name).toHaveProperty("next_tool");
    }
  });

  it("findings carry rule, title, scope, line and fix", async () => {
    const body = await call("design_lint", { html: novice });
    expect(body.verdict).toBe("block");
    for (const f of body.findings) {
      expect(Object.keys(f).slice(0, 5)).toEqual(["rule", "title", "scope", "line", "fix"]);
      expect(typeof f.title).toBe("string");
    }
    expect(body.findings.some((f: { line: number | null }) => typeof f.line === "number")).toBe(true);
  });

  it("next_tool follows the loop", async () => {
    expect((await call("design_lint", { html: novice })).next_tool).toBe("design_autofix");
    const compiled = await call("design_compile", { layout, include_html: false });
    expect(compiled.verdict).not.toBe("block");
    expect(compiled.next_tool).toBe("check_message");
    expect(compiled.next_tool_server).toBe("https://truvek.io/comply/mcp");
    expect((await call("deliver_send_requirements", { provider: "resend" })).next_tool).toBe("deliver_check_dns");
    expect((await call("design_compile", { layout: { meta: {}, sections: [] } })).next_tool).toBe("design_get_schema");
  });
});

describe("url-part encoding and SSRF guard", async () => {
  it("percent-encodes merge values inside URLs", async () => {
    const r = compile(layout, "app");
    const dir = mkdtempSync(join(tmpdir(), "tv-"));
    const file = join(dir, "e.ts");
    writeFileSync(file, r.render_module!);
    const mod = await import(pathToFileURL(file).href);
    const out = mod.render({ unsubscribe_url: "https://e.com/u", subscriber_id: 'a b"&<x>' });
    expect(out.html).toContain("preferences?u=a%20b%22%26%3Cx%3E");
  });
  it("refuses private and non-https targets", async () => {
    const { safeFetch } = await import("../src/brand.js");
    await expect(safeFetch("https://127.0.0.1/")).rejects.toThrow(/private/);
    await expect(safeFetch("http://example.com/")).rejects.toThrow(/https/);
    await expect(safeFetch("https://169.254.169.254/latest/meta-data")).rejects.toThrow(/private/);
  });
  it("treats IPv4-mapped IPv6 and reserved ranges as private", async () => {
    const { privateIp } = await import("../src/brand.js");
    for (const ip of ["::ffff:10.0.0.1", "::ffff:169.254.169.254", "::ffff:127.0.0.1", "198.18.0.1", "192.0.0.8", "fd00::1"]) expect(privateIp(ip)).toBe(true);
    for (const ip of ["93.184.215.14", "::ffff:93.184.215.14", "2606:4700::1111"]) expect(privateIp(ip)).toBe(false);
  });
  it("brand heuristics: header home-link logo beats customer logos; body font beats code font", async () => {
    const { analyseBrand } = await import("../src/brand.js");
    const css = `body { font-family: 'Acme Sans', Arial, sans-serif } button, input { font-family: inherit } pre, code { font-family: 'JetBrains Mono', monospace } .x code { font-family: 'JetBrains Mono', monospace } .y { font-family: inherit } .z { font-family: inherit } a { color: #0a7d55 } .btn { background: #0a7d55 }`;
    const html = `<html><head><meta property="og:site_name" content="Acme"></head><body>
      <header><a href="/"><img src="/img/acme-wordmark.png" alt="Acme"></a></header>
      <section class="customer-logos"><img src="/c/hertz-logo.png" alt="Hertz logo"><img src="/c/urbn-logo.png" alt="URBN logo"></section>
      <img src="/hero.webp" alt="Product shot"></body></html>`;
    const r = analyseBrand(html, "https://acme.example/", css);
    expect(r.brand.logo_candidates[0]).toBe("https://acme.example/img/acme-wordmark.png");
    expect(r.brand.logo_candidates).not.toContain("https://acme.example/c/hertz-logo.png");
    expect(r.brand.fonts.body).toContain("Acme Sans");
    expect(r.brand.colors.primary).toBe("#0a7d55");
  });
  it("brand heuristics: the body font outweighs a font repeated on many minor selectors", async () => {
    const { analyseBrand } = await import("../src/brand.js");
    const minor = [".a", ".b", ".c", ".d", ".e", ".f"].map((s) => `${s} { font-family: 'Widget Serif', serif }`).join(" ");
    const css = `body { font-family: 'Acme Sans', Arial, sans-serif } ${minor} code, kbd { font-family: 'Fira Sans', sans-serif } .k code { font-family: 'Fira Sans' } .m pre { font-family: 'Fira Sans' } .n samp { font-family: 'Fira Sans' } .o code { font-family: 'Fira Sans' } .p code { font-family: 'Fira Sans' } .q code { font-family: 'Fira Sans' }`;
    const r = analyseBrand("<html><body><p>Hi</p></body></html>", "https://acme.example/", css);
    expect(r.brand.fonts.body).toContain("Acme Sans");
    expect(JSON.stringify(r.brand.fonts)).not.toContain("Fira Sans");
  });
  it("blocks DNS rebinding: a host that passes the first check but resolves private at connect", async () => {
    const { safeFetch, pinnedDispatcher } = await import("../src/brand.js");
    // First check sees example.com's real public address. The connection's own lookup
    // then returns 127.0.0.1, as a rebinding DNS server would. The socket must refuse.
    let calls = 0;
    const rebinding = pinnedDispatcher(async () => {
      calls++;
      return [{ address: "127.0.0.1", family: 4 }];
    });
    await expect(safeFetch("https://example.com/", "text/html", rebinding)).rejects.toThrow(/private/);
    expect(calls).toBeGreaterThan(0);
  });
});
