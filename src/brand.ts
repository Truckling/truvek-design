import * as cheerio from "cheerio";
import dns from "node:dns";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";

/**
 * Pull brand tokens from the user's OWN website so a layout traced from a
 * competitor screenshot can be re-skinned in their identity. Network access
 * is guarded against SSRF: https only, public IPs only, size and time capped,
 * redirects re-validated, and every address is re-checked at connect time so
 * DNS rebinding cannot swap in a private IP after the first check.
 */

const MAX_BYTES = 1_500_000;
const TIMEOUT_MS = 8000;

export function privateIp(ip: string): boolean {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    // IPv4-mapped IPv6 (::ffff:10.0.0.1) is judged by its IPv4 part
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return privateIp(mapped[1]);
    return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80") || v.startsWith("::ffff:") || v.startsWith("64:ff9b:");
  }
  const [a, b, c] = ip.split(".").map(Number);
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

const REFUSED = (host: string) => `Refusing to fetch ${host}: resolves to a private or reserved address.`;

type Resolver = (hostname: string) => Promise<{ address: string; family: number }[]>;
const systemResolver: Resolver = (hostname) => lookup(hostname, { all: true });

/**
 * A dispatcher whose socket connects only to addresses that pass privateIp().
 * The check runs inside the connection's own DNS lookup, so the IP that was
 * validated is the IP the socket uses. Exported with an injectable resolver for tests.
 */
export function pinnedDispatcher(resolve: Resolver = systemResolver) {
  const guardedLookup = (hostname: string, options: dns.LookupOptions, callback: (...args: unknown[]) => void) => {
    resolve(hostname).then(
      (addrs) => {
        if (!addrs.length || addrs.some((x) => privateIp(x.address))) return callback(new Error(REFUSED(hostname)));
        if (options?.all) callback(null, addrs);
        else callback(null, addrs[0].address, addrs[0].family);
      },
      (err) => callback(err),
    );
  };
  return new Agent({ connect: { lookup: guardedLookup as never }, connectTimeout: TIMEOUT_MS });
}

const dispatcher = pinnedDispatcher();

async function assertPublic(url: URL) {
  if (url.protocol !== "https:") throw new Error("Only https URLs are fetched.");
  if (url.username || url.password) throw new Error("Credentials in URLs are not allowed.");
  // IP literals skip DNS, so they are checked here. Hostnames are checked here for a
  // clear early error, and again at connect time by the pinned dispatcher.
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => privateIp(a.address))) throw new Error(REFUSED(url.hostname));
}

export async function safeFetch(raw: string, accept = "text/html", via = dispatcher): Promise<{ url: string; body: string }> {
  let url = new URL(raw);
  for (let hop = 0; hop < 4; hop++) {
    await assertPublic(url);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      let res;
      try {
        res = await undiciFetch(url, { dispatcher: via, redirect: "manual", signal: ctrl.signal, headers: { accept, "user-agent": "TruvekDesign/0.1 (+https://truvek.io)" } });
      } catch (e) {
        // undici wraps connect errors as "fetch failed"; surface our refusal message
        const cause = (e as { cause?: Error }).cause;
        if (cause?.message?.startsWith("Refusing")) throw cause;
        throw e;
      }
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

  return analyseBrand(page.body, page.url, css, evidence);
}

/** Pure part of brand extraction: no network, so it can be tested on fixed HTML. */
export function analyseBrand(html: string, pageUrl: string, css: string, evidence: string[] = []) {
  const $ = cheerio.load(html);
  const page = { url: pageUrl };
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
  // Keep the response small for agents: 12 variables at most, brand and primary names first
  const varNames = Object.keys(vars).sort((a, b) => Number(/primary|brand/i.test(b)) - Number(/primary|brand/i.test(a)));
  for (const name of varNames.slice(12)) delete vars[name];

  // Score font-family declarations by where they apply. body/html set the page font;
  // code, pre and kbd blocks are monospace and never the brand font.
  const fontScores = new Map<string, number>();
  // CSS keywords like inherit are not fonts; treat them like monospace and skip them
  const MONO = /mono|courier|consolas|menlo|monaco|code|^(inherit|initial|unset|revert|revert-layer)$/i;
  for (const m of css.matchAll(/([^{}]*)\{[^{}]*?font-family\s*:\s*([^;}{]+)/gi)) {
    const selector = m[1].trim().toLowerCase();
    const f = m[2].trim().replace(/!important/, "").trim();
    if (/var\(/.test(f) || MONO.test(f) || /\b(code|pre|kbd|samp)\b/.test(selector)) continue;
    const weight = /(^|[\s,])(html|body|:root)\b/.test(selector) ? 10 : /(^|[\s,])h[1-3]\b/.test(selector) ? 3 : 1;
    fontScores.set(f, (fontScores.get(f) ?? 0) + weight);
  }
  for (const el of $("[style]").toArray()) {
    const f = ($(el).attr("style") ?? "").match(/font-family\s*:\s*([^;]+)/i)?.[1]?.trim();
    if (f && !MONO.test(f) && !/var\(/.test(f)) fontScores.set(f, (fontScores.get(f) ?? 0) + 1);
  }
  const topFont = [...fontScores.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const isSerif = topFont ? /serif/i.test(topFont) && !/sans/i.test(topFont) : false;
  const safeStack = isSerif ? "Georgia, 'Times New Roman', serif" : "Helvetica, Arial, sans-serif";
  const firstFamily = topFont?.split(",")[0].trim().replace(/["']/g, "");

  // Score logo candidates. The site's own logo is usually an image inside a link to the
  // home page in the header. Customer and partner logo strips also say "logo", so images
  // inside those sections are pushed down.
  const origin = new URL(page.url).origin;
  const siteName = ($('meta[property="og:site_name"]').attr("content") ?? new URL(page.url).hostname.replace(/^www\./, "").split(".")[0]).toLowerCase();
  const scored: { url: string; score: number }[] = [];
  $("img").each((_, el) => {
    const img = $(el);
    const src = img.attr("src") ?? img.attr("data-src");
    if (!src || src.startsWith("data:")) return;
    const alt = (img.attr("alt") ?? "").toLowerCase();
    const hints = `${img.attr("class") ?? ""} ${img.attr("id") ?? ""} ${src}`.toLowerCase();
    let score = 0;
    if (img.closest("header, nav, [role=banner]").length) score += 5;
    const homeHref = img.closest("a").attr("href");
    if (homeHref && (homeHref === "/" || homeHref.replace(/\/$/, "") === origin)) score += 6;
    if (/logo/.test(hints) || /logo/.test(alt)) score += 3;
    if (alt.includes(siteName)) score += 3;
    const section = img.parents().toArray().map((p) => `${$(p).attr("class") ?? ""} ${$(p).attr("id") ?? ""}`).join(" ").toLowerCase();
    if (/customer|client|partner|testimonial|logos|marquee|carousel|accordion|case-stud|trusted/.test(section)) score -= 8;
    if (score > 0) scored.push({ url: new URL(src, page.url).toString(), score });
  });
  scored.sort((a, b) => b.score - a.score);
  const fallbacks = [$('link[rel="apple-touch-icon"]').attr("href"), $('meta[property="og:image"]').attr("content")]
    .filter(Boolean)
    .map((u) => new URL(u as string, page.url).toString());
  const logoCandidates = [...new Set([...scored.map((c) => c.url), ...fallbacks])];
  const logo = logoCandidates[0];
  if (!scored.length && fallbacks.length) evidence.push("no logo <img> found in the page; candidates are the touch icon and share image");
  const warnings: string[] = [];
  if (logo && /\.svg(\?|$)/i.test(logo)) warnings.push("Logo is SVG. Export a PNG at 2x display size for email; Gmail and Outlook will not render SVG.");
  if (logo && /\.(webp|avif)(\?|$)/i.test(logo)) warnings.push("Logo is WebP or AVIF. Outlook for Windows does not display these; export a PNG at 2x display size.");
  if (!logo) warnings.push("No logo image found (it may be an inline SVG). Ask the user for a PNG logo at 2x display size.");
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
