import * as cheerio from "cheerio";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Pull brand tokens from the user's OWN website so a layout traced from a
 * competitor screenshot can be re-skinned in their identity. Network access
 * is guarded against SSRF: https only, public IPs only, size and time capped,
 * redirects re-validated.
 */

const MAX_BYTES = 1_500_000;
const TIMEOUT_MS = 8000;

function privateIp(ip: string) {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    return v === "::1" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80") || v.startsWith("::ffff:127.") || v === "::";
  }
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a >= 224
  );
}

async function assertPublic(url: URL) {
  if (url.protocol !== "https:") throw new Error("Only https URLs are fetched.");
  if (url.username || url.password) throw new Error("Credentials in URLs are not allowed.");
  const addrs = isIP(url.hostname) ? [{ address: url.hostname }] : await lookup(url.hostname, { all: true });
  if (!addrs.length || addrs.some((a) => privateIp(a.address))) throw new Error(`Refusing to fetch ${url.hostname}: resolves to a private or reserved address.`);
}

export async function safeFetch(raw: string, accept = "text/html"): Promise<{ url: string; body: string }> {
  let url = new URL(raw);
  for (let hop = 0; hop < 4; hop++) {
    await assertPublic(url);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, { redirect: "manual", signal: ctrl.signal, headers: { accept, "user-agent": "TruvekDesign/0.1 (+https://truvek.io)" } });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        url = new URL(res.headers.get("location")!, url);
        continue;
      }
      if (!res.ok) throw new Error(`Fetch failed with HTTP ${res.status}.`);
      const reader = res.body?.getReader();
      if (!reader) return { url: url.toString(), body: "" };
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_BYTES) {
          await reader.cancel();
          break;
        }
        chunks.push(value);
      }
      return { url: url.toString(), body: Buffer.concat(chunks).toString("utf8") };
    } finally {
      clearTimeout(t);
    }
  }
  throw new Error("Too many redirects.");
}

const HEX = /#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g;

function norm(h: string) {
  h = h.toLowerCase();
  return h.length === 4 ? `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}` : h;
}
function sat(h: string) {
  const r = parseInt(h.slice(1, 3), 16) / 255, g = parseInt(h.slice(3, 5), 16) / 255, b = parseInt(h.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  return { s: max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1)), l };
}

export async function extractBrand(siteUrl: string) {
  const page = await safeFetch(siteUrl);
  const $ = cheerio.load(page.body);
  const evidence: string[] = [];
  let css = $("style").text() + " " + $("[style]").toArray().map((e) => $(e).attr("style")).join(";");

  const sheets = $('link[rel="stylesheet"]').toArray().map((e) => $(e).attr("href")).filter(Boolean).slice(0, 3) as string[];
  for (const href of sheets) {
    try {
      const s = await safeFetch(new URL(href, page.url).toString(), "text/css");
      css += " " + s.body;
      evidence.push(`stylesheet: ${new URL(href, page.url).hostname}`);
    } catch {
      /* skip unreachable stylesheet */
    }
  }

  const counts = new Map<string, number>();
  for (const m of css.matchAll(HEX)) counts.set(norm(m[0]), (counts.get(norm(m[0])) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([h]) => h);
  const themeColor = $('meta[name="theme-color"]').attr("content");
  const chroma = ranked.filter((h) => sat(h).s > 0.35 && sat(h).l > 0.15 && sat(h).l < 0.8);
  const primary = (themeColor && /^#[0-9a-f]{3,6}$/i.test(themeColor) ? norm(themeColor) : undefined) ?? chroma[0];
  if (themeColor) evidence.push(`meta theme-color ${themeColor}`);
  const darks = ranked.filter((h) => sat(h).l < 0.25);
  const lights = ranked.filter((h) => sat(h).l > 0.93);

  const vars: Record<string, string> = {};
  for (const m of css.matchAll(/--([\w-]*(?:primary|brand|accent|background|foreground|text)[\w-]*)\s*:\s*(#[0-9a-fA-F]{3,6})/gi)) vars[m[1]] = norm(m[2]);

  const fontCounts = new Map<string, number>();
  for (const m of css.matchAll(/font-family\s*:\s*([^;}{]+)/gi)) {
    const f = m[1].trim().replace(/!important/, "").trim();
    if (/var\(/.test(f)) continue;
    fontCounts.set(f, (fontCounts.get(f) ?? 0) + 1);
  }
  const topFont = [...fontCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const isSerif = topFont ? /serif/i.test(topFont) && !/sans/i.test(topFont) : false;
  const safeStack = isSerif ? "Georgia, 'Times New Roman', serif" : "Helvetica, Arial, sans-serif";
  const firstFamily = topFont?.split(",")[0].trim().replace(/["']/g, "");

  const logoCandidates = [
    ...$("header img, nav img, a[href='/'] img, img[class*=logo i], img[alt*=logo i], img[src*=logo i]")
      .toArray()
      .map((e) => $(e).attr("src")),
    $('meta[property="og:image"]').attr("content"),
    $('link[rel="apple-touch-icon"]').attr("href"),
  ]
    .filter(Boolean)
    .map((s) => new URL(s as string, page.url).toString());
  const logo = logoCandidates[0];
  const warnings: string[] = [];
  if (logo && /\.svg(\?|$)/i.test(logo)) warnings.push("Logo is SVG. Export a PNG at 2x display size for email; Gmail and Outlook will not render SVG.");
  if (!primary) warnings.push("No clear brand colour found. Ask the user for their primary colour.");
  if (topFont && !/arial|helvetica|georgia|verdana|tahoma|times|trebuchet/i.test(topFont)) {
    warnings.push(`Brand font "${firstFamily}" is a web font. Most inboxes (Gmail, Outlook) will show the fallback stack instead.`);
  }

  return {
    source: page.url,
    brand: {
      colors: {
        primary: primary ?? "#0B5FFF",
        link: primary ?? "#0B5FFF",
        text: darks[0] ?? "#1F2328",
        background: lights.find((h) => h !== "#ffffff") ?? "#F4F4F5",
        surface: "#FFFFFF",
      },
      fonts: {
        heading: firstFamily && !/arial|helvetica|georgia/i.test(firstFamily) ? `'${firstFamily}', ${safeStack}` : safeStack,
        body: firstFamily && !/arial|helvetica|georgia/i.test(firstFamily) ? `'${firstFamily}', ${safeStack}` : safeStack,
      },
      logo_candidates: logoCandidates.slice(0, 4),
    },
    palette_ranked: ranked.slice(0, 12),
    css_variables: vars,
    confidence: primary && topFont ? "medium" : "low",
    evidence,
    warnings,
    next_step:
      "Confirm the primary colour and logo with the user if confidence is low, check text/primary contrast with design_lint after compiling, and pass these values as layout.brand.",
  };
}
