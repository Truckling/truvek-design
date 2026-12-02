import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { checkDns, isRootDomain, normaliseDomain, type DnsLookup } from "../src/dns.js";
import { createServer } from "../src/server.js";

/** A fake DNS: TXT and MX answers by name; anything not listed has no records. */
function fakeDns(txt: Record<string, string[]>, mx: Record<string, string[]> = {}): DnsLookup {
  return { txt: async (n) => txt[n] ?? [], mx: async (n) => mx[n] ?? [] };
}

const good = fakeDns(
  {
    "news.example.com": ["v=spf1 include:_spf.resend.com ~all", "google-site-verification=abc"],
    "_spf.resend.com": ["v=spf1 ip4:1.2.3.0/24 -all"],
    "_dmarc.news.example.com": ["v=DMARC1; p=quarantine; rua=mailto:d@example.com"],
    "resend._domainkey.news.example.com": ["p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC"],
  },
  { "news.example.com": ["feedback-smtp.resend.com"] },
);

const rules = (r: { findings: { rule: string }[] }) => r.findings.map((f) => f.rule).sort();

describe("deliver_check_dns", () => {
  it("passes a well set up sending subdomain", async () => {
    const r = await checkDns("news.example.com", { kind: "marketing", dkim_selectors: [] }, good);
    expect(r.verdict).toBe("pass");
    expect(r.findings).toEqual([]);
    expect(r.dkim.found_selectors).toEqual(["resend"]);
    expect(r.spf).toMatchObject({ dns_lookups: 1, all: "~all" });
  });

  it("blocks a domain with no SPF or DMARC", async () => {
    const r = await checkDns("example.com", { kind: "transactional", dkim_selectors: [] }, fakeDns({}));
    expect(r.verdict).toBe("block");
    expect(rules(r)).toEqual(["dkim-not-found", "dmarc-missing", "mx-missing", "spf-missing"]);
    expect(r.findings[0]).toMatchObject({ scope: "dns", line: null });
    expect(Object.keys(r.findings[0]).slice(0, 5)).toEqual(["rule", "title", "scope", "line", "fix"]);
  });

  it("counts nested SPF lookups past the limit of 10", async () => {
    const txt: Record<string, string[]> = { "example.com": ["v=spf1 include:a.test include:b.test mx a ~all"] };
    txt["a.test"] = ["v=spf1 include:c.test include:d.test include:e.test a mx ~all"];
    txt["b.test"] = ["v=spf1 include:f.test exists:%{i}.x.test ~all"];
    for (const n of ["c", "d", "e", "f"]) txt[`${n}.test`] = ["v=spf1 a ~all"];
    const r = await checkDns("example.com", { kind: "transactional", dkim_selectors: [] }, fakeDns(txt));
    expect(r.spf.dns_lookups).toBe(15); // 4 at the top, 5 in a.test, 2 in b.test, 1 in each of c to f
    expect(rules(r)).toContain("spf-too-many-lookups");
  });

  it("flags +all, broken includes, two SPF records and p=none", async () => {
    const plusAll = await checkDns("example.com", { kind: "transactional", dkim_selectors: [] }, fakeDns({ "example.com": ["v=spf1 include:gone.test +all"] }));
    expect(rules(plusAll)).toEqual(expect.arrayContaining(["spf-pass-all", "spf-include-broken"]));
    const two = await checkDns("example.com", { kind: "transactional", dkim_selectors: [] }, fakeDns({ "example.com": ["v=spf1 -all", "v=spf1 ~all"], "_dmarc.example.com": ["v=DMARC1; p=none"] }));
    expect(rules(two)).toEqual(expect.arrayContaining(["spf-multiple", "dmarc-policy-none"]));
  });

  it("reports a selector the caller named that has no key, and revoked keys", async () => {
    const dns = fakeDns({ "example.com": ["v=spf1 -all"], "_dmarc.example.com": ["v=DMARC1; p=reject"], "k1._domainkey.example.com": ["v=DKIM1; p="] }, { "example.com": ["mx.example.com"] });
    const r = await checkDns("example.com", { kind: "transactional", dkim_selectors: ["abc123"] }, dns);
    expect(rules(r)).toEqual(["dkim-key-revoked", "dkim-selector-missing"]);
  });

  it("warns about marketing on the main domain, including two-part suffixes", async () => {
    expect(isRootDomain("example.com")).toBe(true);
    expect(isRootDomain("example.com.au")).toBe(true);
    expect(isRootDomain("news.example.com.au")).toBe(false);
    const r = await checkDns("example.com.au", { kind: "marketing", dkim_selectors: [] }, fakeDns({}));
    expect(rules(r)).toContain("marketing-on-root-domain");
  });

  it("accepts addresses and URLs, and refuses internal names", () => {
    expect(normaliseDomain("Hello@Mail.Example.com")).toBe("mail.example.com");
    expect(normaliseDomain("https://example.com/path")).toBe("example.com");
    expect(normaliseDomain("truvek-design.railway.internal")).toHaveProperty("error");
    expect(normaliseDomain("localhost")).toHaveProperty("error");
    expect(normaliseDomain("10.0.0.1")).toHaveProperty("error");
  });

  it("runs through the MCP tool with the standard envelope", async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const server = createServer(good);
    await server.connect(a);
    const client = new Client({ name: "t", version: "1" });
    await client.connect(b);
    const res = await client.callTool({ name: "deliver_check_dns", arguments: { domain: "news.example.com" } });
    const body = JSON.parse((res.content as { text: string }[])[0].text);
    expect(Object.keys(body).slice(0, 3)).toEqual(["verdict", "findings", "next_tool"]);
    expect(body).toMatchObject({ verdict: "pass", next_tool: null, domain: "news.example.com" });
    const bad = await client.callTool({ name: "deliver_check_dns", arguments: { domain: "x.railway.internal" } });
    expect(bad.isError).toBe(true);
    const req = await client.callTool({ name: "deliver_send_requirements", arguments: { provider: "resend" } });
    expect(JSON.parse((req.content as { text: string }[])[0].text).next_tool).toBe("deliver_check_dns");
  });
});
