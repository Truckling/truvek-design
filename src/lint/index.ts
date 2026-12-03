import * as cheerio from "cheerio";
import type { AnyNode, Element } from "domhandler";
import { RULES, RULESET_VERSION, Severity } from "./rules.js";

export interface LintOptions {
  /** template: merge tags are expected. rendered: the exact HTML a recipient gets. */
  stage?: "template" | "rendered";
  kind?: "marketing" | "transactional";
  verbosity?: "full" | "compact";
}

export interface Evidence {
  line?: number;
  snippet: string;
}

export interface Finding {
  rule: string;
  severity: Severity;
  category: string;
  title: string;
  message: string;
  count: number;
  evidence: Evidence[];
  why?: string;
  affects?: string[];
  fix: string;
  autofixable: boolean;
}

export interface LintReport {
  pass: boolean;
  score: number;
  ruleset_version: string;
  stage: "template" | "rendered";
  kind: "marketing" | "transactional";
  size_bytes: number;
  detected_dialects: string[];
  counts: { error: number; warning: number; info: number };
  summary: string;
  findings: Finding[];
  next_step: string;
}

const GMAIL_CLIP = 102 * 1024;
const PRIVATE_HOST =
  /^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?|.*\.local$|.*\.internal$|.*\.localhost$)/i;
const PREVIEW_HOST = /(ngrok(-free)?\.(io|app|dev)|\.loca\.lt|trycloudflare\.com|-git-[\w-]+\.vercel\.app|deploy-preview-\d+--[\w-]+\.netlify\.app)$/i;
const TEMPLATE_TOKEN = /(\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}|%%=?[\s\S]*?=?%%|\$\{[^}]*\})/;
const LEAKED = /(^|[\s>:,(])(undefined|null|NaN|\[object Object\]|Invalid Date)(?=$|[\s<.,!?:;)])/;
const TAILWIND =
  /^(flex|inline-flex|grid|hidden|block|items-\w+|justify-\w+|gap-\d+|space-[xy]-\d+|[pm][xytrbl]?-\d+(\.\d)?|w-(\d+|full|screen)|h-\d+|max-w-\w+|text-(xs|sm|base|lg|[2-9]?xl|center|left|right|\w+-\d{2,3})|bg-\w+(-\d{2,3})?|rounded(-\w+)?|font-(bold|semibold|medium|light)|shadow(-\w+)?|border(-\w+)?)$/;
const GENERIC_FONTS = /(serif|sans-serif|monospace|cursive|system-ui|fantasy)\s*$/i;

function lineAt(raw: string, offset: number) {
  let n = 1;
  for (let i = 0; i < offset && i < raw.length; i++) if (raw.charCodeAt(i) === 10) n++;
  return n;
}

const UNSUB_WORDS = /unsubscribe|opt[\s-]?out|(manage|update|change)\s+(your\s+)?((email|subscription|communication)s?\s+)?preferences/i;
// Font hosts, or a self-hosted font stylesheet (a /fonts/, __fonts__ or /typography/ path, or a font host name).
const FONT_CSS = /^https:\/\/((fonts\.googleapis\.com|use\.typekit\.net|fonts\.bunny\.net|fast\.fonts\.net|cloud\.typography\.com)\/|font[\w-]*\.[^/]+\/|[^?#]*\/_*(fonts?|typography)_*\/)/i;

// No visible text and no image bigger than a 1px tracking pixel.
function isEmptyBlock($: cheerio.CheerioAPI, el: AnyNode) {
  const node = $(el);
  if (node.text().trim()) return false;
  return node.find("img").toArray().every((img) => {
    const w = Number($(img).attr("width") ?? "0");
    const h = Number($(img).attr("height") ?? "0");
    return w <= 1 && h <= 1 && !!($(img).attr("width") || $(img).attr("height"));
  });
}

function snippetOf(s: string, max = 140) {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? one.slice(0, max) + "…" : one;
}

function parseStyle(style: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!style) return out;
  for (const decl of style.split(";")) {
    const i = decl.indexOf(":");
    if (i < 0) continue;
    out[decl.slice(0, i).trim().toLowerCase()] = decl.slice(i + 1).trim();
  }
  return out;
}

function hexToRgb(c: string): [number, number, number] | null {
  let s = c.trim().toLowerCase();
  const named: Record<string, string> = { white: "#ffffff", black: "#000000" };
  s = named[s] ?? s;
  const m3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s);
  if (m3) s = `#${m3[1]}${m3[1]}${m3[2]}${m3[2]}${m3[3]}${m3[3]}`;
  const m = /^#([0-9a-f]{6})$/.exec(s);
  if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)];
  const rgb = /^rgba?\((\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(s);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  return null;
}

function luminance([r, g, b]: [number, number, number]) {
  const f = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function contrast(a: string, b: string): number | null {
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  if (!x || !y) return null;
  const [l1, l2] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return (l1 + 0.05) / (l2 + 0.05);
}

export function detectDialects(raw: string): string[] {
  const d = new Set<string>();
  if (/%%=|%%\[|\]%%|%%[a-z_]+%%/i.test(raw)) d.add("ampscript");
  if (/\{%-?\s*\w+|\{\{\s*\$\{|\{\{[^}]*\|\s*default\s*:/.test(raw)) d.add("liquid");
  if (/\{\{[#/^](if|each|unless|with)\b|\{\{\{/.test(raw)) d.add("handlebars");
  if (/\{\{[a-zA-Z_][\w.]*\|(?!\s*(default|lookup|date|upper|lower|capitalize|escape|url_encode|money|truncate|strip|title|floatformat|safe)\b)[^}]*\}\}/.test(raw)) d.add("truvek-neutral");
  if (/\$\{[^}]*\}/.test(raw.replace(/\{\{[\s\S]*?\}\}/g, ""))) d.add("js-template-literal");
  return [...d];
}

class Collector {
  private map = new Map<string, Finding>();
  constructor(private verbosity: "full" | "compact") {}
  add(ruleId: string, message: string, ev?: Evidence) {
    const r = RULES[ruleId];
    if (!r) throw new Error(`Unknown rule ${ruleId}`);
    let f = this.map.get(ruleId);
    if (!f) {
      f = {
        rule: r.id,
        severity: r.severity,
        category: r.category,
        title: r.title,
        message,
        count: 0,
        evidence: [],
        fix: r.fix,
        autofixable: !!r.autofix,
      };
      if (this.verbosity === "full") {
        f.why = r.why;
        f.affects = r.affects;
      }
      this.map.set(ruleId, f);
    }
    f.count++;
    if (ev && f.evidence.length < 5) f.evidence.push(ev);
  }
  findings() {
    const order: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
    return [...this.map.values()].sort((a, b) => order[a.severity] - order[b.severity]);
  }
}

export function lint(raw: string, opts: LintOptions = {}): LintReport {
  const stage = opts.stage ?? "template";
  const kind = opts.kind ?? "marketing";
  const c = new Collector(opts.verbosity ?? "full");
  const $ = cheerio.load(raw, { sourceCodeLocationInfo: true } as cheerio.CheerioOptions);
  const loc = (el: AnyNode): Evidence => {
    const l = (el as Element & { sourceCodeLocation?: { startLine: number } }).sourceCodeLocation;
    return { line: l?.startLine, snippet: snippetOf($.html(el).slice(0, 240)) };
  };
  const regexEv = (re: RegExp, s: string, max = 5): Evidence[] => {
    const out: Evidence[] = [];
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
    for (const m of s.matchAll(g)) {
      out.push({ line: lineAt(s, m.index ?? 0), snippet: snippetOf(s.slice(Math.max(0, (m.index ?? 0) - 30), (m.index ?? 0) + 80)) });
      if (out.length >= max) break;
    }
    return out;
  };
  const dialects = detectDialects(raw);

  // ---------- size ----------
  const size = Buffer.byteLength(raw, "utf8");
  if (size > GMAIL_CLIP) c.add("gmail-clip", `HTML is ${(size / 1024).toFixed(1)} KB, over Gmail's ~102 KB clip limit.`);
  else if (size > 85 * 1024) c.add("gmail-clip-near", `HTML is ${(size / 1024).toFixed(1)} KB; tracking added at send time may push it over 102 KB.`);

  // ---------- document structure ----------
  if (!/^\s*<!doctype html/i.test(raw)) c.add("missing-doctype", "Document does not start with <!DOCTYPE html>.");
  if (!$("html").attr("lang")) c.add("missing-lang", "<html> has no lang attribute.");
  const missingMeta: string[] = [];
  if (!$("meta[charset]").length && !$('meta[http-equiv="Content-Type" i]').length) missingMeta.push("charset");
  if (!$('meta[name="viewport"]').length) missingMeta.push("viewport");
  if (!$('meta[name="color-scheme"]').length) missingMeta.push("color-scheme");
  if (missingMeta.length) c.add("missing-meta", `Missing meta: ${missingMeta.join(", ")}.`);
  if (!$("title").text().trim()) c.add("missing-title", "No <title> set.");
  if (!/prefers-color-scheme/.test(raw) && !$('meta[name="color-scheme"]').length) c.add("no-dark-mode-styles", "No dark mode styles or color-scheme declaration.");

  // ---------- unsupported elements ----------
  // JSON-LD (Gmail's schema.org markup for actions and promotions) is data, not code, so it is allowed.
  $("script").not('[type="application/ld+json" i]').each((_, el) => c.add("script-tag", "Script tags are stripped and raise spam scores.", loc(el)));
  $("form, input, select, textarea, button").each((_, el) => c.add("form-element", `<${(el as Element).tagName}> does nothing in most inboxes.`, loc(el)));
  $("iframe, video, audio, object, embed").each((_, el) => c.add("embedded-media", `<${(el as Element).tagName}> is stripped by most clients.`, loc(el)));
  $("svg").each((_, el) => c.add("inline-svg", "Inline SVG will not render in Gmail or Outlook.", loc(el)));
  // Web font stylesheets are a progressive enhancement (Apple Mail loads them, others fall back);
  // webfont-no-fallback covers the risk. Any other linked stylesheet loses styles.
  $('link[rel="stylesheet" i]').each((_, el) => {
    if (!FONT_CSS.test($(el).attr("href") ?? "")) c.add("external-stylesheet", "Linked stylesheet is ignored by Gmail and Outlook.", loc(el));
  });

  // ---------- codegen leftovers ----------
  const bodyClone = $("body").clone();
  bodyClone.find("style, script").remove();
  const visibleText = bodyClone.text();
  const attrText = $("[href],[src],[alt],[title]")
    .toArray()
    .map((el) => ["href", "src", "alt", "title"].map((a) => $(el).attr(a) ?? "").join(" "))
    .join(" ");
  if (dialects.includes("js-template-literal")) {
    c.add("unrendered-template-literal", "Found raw ${...} in the HTML.", regexEv(/\$\{[^}]*\}/, raw.replace(/\{\{[\s\S]*?\}\}/g, (m) => " ".repeat(m.length)))[0]);
  }
  if (stage === "rendered" && TEMPLATE_TOKEN.test(visibleText + " " + attrText + " " + $("title").text())) {
    for (const ev of regexEv(/\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}|%%[^%\s]{1,60}%%/, raw)) c.add("unrendered-merge-tag", "Template syntax is visible in the rendered email.", ev);
  }
  const leakSource = visibleText + " " + attrText;
  if (LEAKED.test(leakSource)) {
    const m = LEAKED.exec(leakSource)!;
    const ev = regexEv(new RegExp(`(^|[\\s>:,(])${m[2].replace(/[[\]]/g, "\\$&")}(?=$|[\\s<.,!?:;)])`), raw)[0];
    c.add("leaked-js-value", `"${m[2]}" appears in the email copy or attributes.`, ev);
  }
  $("[classname],[htmlfor]").each((_, el) => c.add("react-attribute-leftover", "JSX attribute found.", loc(el)));
  if (/style=\{\{/.test(raw)) c.add("react-attribute-leftover", "JSX style object found.", regexEv(/style=\{\{/, raw)[0]);
  let twCount = 0;
  let twEv: Evidence | undefined;
  $("[class]").each((_, el) => {
    const cls = ($(el).attr("class") ?? "").split(/\s+/);
    const tw = cls.filter((x) => TAILWIND.test(x.replace(/^(sm|md|lg|dark):/, "")));
    if (tw.length >= 2 && !$(el).attr("style")) {
      twCount++;
      twEv ??= loc(el);
    }
  });
  if (twCount >= 3) c.add("tailwind-classes", `${twCount} elements rely on utility classes with no inline styles.`, twEv);

  // ---------- CSS ----------
  let hasMaxWidth = false;
  const fontStacks = new Set<string>();
  $("[style]").each((_, el) => {
    const st = parseStyle($(el).attr("style"));
    const ev = () => loc(el);
    if (/^(inline-)?(flex|grid)$/i.test(st.display ?? "")) c.add("css-flex-grid", `display:${st.display} is ignored by Outlook.`, ev());
    // Empty hidden blocks (tracking, preheader spacers) are harmless when the position is stripped.
    if (/^(absolute|fixed|sticky)$/i.test(st.position ?? "") && st.display !== "none" && !isEmptyBlock($, el)) c.add("css-position", `position:${st.position} is stripped.`, ev());
    if (Object.values(st).some((v) => /var\(--/.test(v))) c.add("css-variables", "CSS variable used in inline style.", ev());
    if (Object.values(st).some((v) => /\d(rem|vw|vh)\b|calc\(/.test(v))) c.add("css-modern-units", "rem/vw/vh/calc() in inline style.", ev());
    if ((st["background-image"] || /url\(/.test(st.background ?? "")) && !/v:(rect|fill)/.test(raw)) c.add("css-background-image", "CSS background image with no VML fallback.", ev());
    if (st.float && /left|right/.test(st.float)) c.add("css-float", "float used for layout.", ev());
    if (["gap", "object-fit", "transform", "animation", "box-shadow", "filter"].some((p) => st[p])) c.add("css-unsupported-misc", "Poorly supported CSS property in use.", ev());
    if (st["max-width"] && /^(div|table)$/i.test((el as Element).tagName)) hasMaxWidth = true;
    const w = /^(\d+)px$/.exec(st.width ?? "");
    if (w && Number(w[1]) > 640 && (el as Element).tagName !== "img") c.add("too-wide", `Fixed width ${w[1]}px.`, ev());
    if (st["font-family"]) fontStacks.add(st["font-family"]);
    const fs = /^(\d+(\.\d+)?)px$/.exec(st["font-size"] ?? "");
    if (fs && Number(fs[1]) < 13 && $(el).text().trim().length > 20 && !/display:\s*none/.test($(el).attr("style") ?? "")) {
      c.add("font-too-small", `font-size ${fs[1]}px on visible text.`, ev());
    }
    if ((el as Element).tagName === "a" && st.padding && (st["background-color"] || st.background) && !/v:roundrect/.test(raw)) {
      c.add("anchor-button-no-vml", "Padded link button without VML fallback.", ev());
    }
  });
  const styleBlocks = $("style").text();
  if (/display\s*:\s*(inline-)?(flex|grid)/i.test(styleBlocks)) c.add("css-flex-grid", "Flex/grid declared in <style> block.", regexEv(/display\s*:\s*(inline-)?(flex|grid)/i, raw)[0]);
  if (/var\(--/.test(styleBlocks)) c.add("css-variables", "CSS variables in <style> block.", regexEv(/var\(--/, raw)[0]);
  if (hasMaxWidth && !/<!--\[if (gte )?mso/i.test(raw)) c.add("div-maxwidth-no-ghost", "max-width container with no Outlook conditional table.");
  for (const stack of fontStacks) {
    if (!GENERIC_FONTS.test(stack.replace(/['"]/g, ""))) c.add("webfont-no-fallback", `font-family "${snippetOf(stack, 60)}" has no generic fallback.`);
  }
  $("[width]").each((_, el) => {
    const w = Number($(el).attr("width"));
    if (w > 640 && (el as Element).tagName !== "img") c.add("too-wide", `width="${w}" attribute.`, loc(el));
  });

  // ---------- tables ----------
  $("table").each((_, el) => {
    const t = $(el);
    if (!t.attr("role")) c.add("table-no-role", "Layout table missing role=\"presentation\".", loc(el));
    if (t.attr("cellpadding") === undefined || t.attr("cellspacing") === undefined) c.add("table-no-reset", "Table missing cellpadding/cellspacing reset.", loc(el));
  });

  // ---------- images ----------
  const imgs = $("img");
  imgs.each((_, el) => {
    const img = $(el);
    const src = (img.attr("src") ?? "").trim();
    if (img.attr("alt") === undefined) c.add("img-missing-alt", "Image has no alt attribute.", loc(el));
    if (!img.attr("width")) c.add("img-missing-width", "Image has no width attribute.", loc(el));
    const st = parseStyle(img.attr("style"));
    if (st.display !== "block" && !img.closest("[style*='display:none']").length) c.add("img-not-block", "Image is not display:block.", loc(el));
    if (/^data:/i.test(src)) c.add("img-data-uri", "Image embedded as a data: URI.", { ...loc(el), snippet: snippetOf(src, 60) });
    else if (/\.svg(\?|#|$)/i.test(src)) c.add("img-svg-src", "SVG image source.", loc(el));
    else if (/placehold\.co|placeholder\.com|via\.placeholder|picsum\.photos|dummyimage\.com/i.test(src)) c.add("img-placeholder", "Placeholder image in use.", loc(el));
    else if (TEMPLATE_TOKEN.test(src) && stage === "template") {
      /* merge-driven image, checked at render time */
    } else if (!/^https:\/\//i.test(src)) c.add("img-insecure-or-local", `Image source "${snippetOf(src, 60)}" is not a public https URL.`, loc(el));
    else {
      try {
        const host = new URL(src).hostname;
        if (PRIVATE_HOST.test(host) || PREVIEW_HOST.test(host)) c.add("img-insecure-or-local", `Image hosted on ${host}.`, loc(el));
      } catch {
        c.add("img-insecure-or-local", "Image URL does not parse.", loc(el));
      }
    }
  });
  const liveText = visibleText.replace(/[\u034F\u200C\u00A0\s]+/g, " ").trim();
  if (imgs.length >= 2 && liveText.length < 250) c.add("image-heavy", `Only ${liveText.length} characters of live text across ${imgs.length} images.`);

  // ---------- links ----------
  let unsubFound = false;
  $("a").each((_, el) => {
    const a = $(el);
    const href = (a.attr("href") ?? "").trim();
    const text = a.text().trim();
    // The link itself, an image inside it ("Unsubscribe" button), or the short sentence around it
    // ("Click here to unsubscribe") all count as an unsubscribe link.
    const label = [text, a.attr("title") ?? "", a.attr("aria-label") ?? "", ...a.find("img").toArray().map((i) => $(i).attr("alt") ?? "")].join(" ");
    const block = a.closest("p, td, li, div").first().text().replace(/\s+/g, " ");
    const at = Math.max(0, block.indexOf(text.replace(/\s+/g, " ")));
    const context = block.slice(Math.max(0, at - 120), at + text.length + 120);
    if (UNSUB_WORDS.test(label) || /unsub|opt-?out|unsubscribe_link|set_user_to_unsubscribed_url|unsubscribe_url/i.test(href) || UNSUB_WORDS.test(context)) unsubFound = true;
    if (/\{%\s*unsubscribe\s*(%|')/.test(href)) c.add("klaviyo-unsubscribe-in-href", "{% unsubscribe %} inside href.", loc(el));
    if (!href || href === "#" || /^javascript:/i.test(href)) {
      c.add("link-empty", `Link "${snippetOf(text, 40)}" has href="${href}".`, loc(el));
      return;
    }
    if (/^(mailto:|tel:|sms:)/i.test(href)) return;
    if (TEMPLATE_TOKEN.test(href) && stage === "template" && !/^https?:\/\//i.test(href)) return;
    if (!/^https?:\/\//i.test(href)) {
      c.add("link-relative-or-local", `Relative link "${snippetOf(href, 60)}".`, loc(el));
      return;
    }
    try {
      const u = new URL(href.replace(TEMPLATE_TOKEN, "x"));
      if (PRIVATE_HOST.test(u.hostname) || PREVIEW_HOST.test(u.hostname)) c.add("link-relative-or-local", `Link to ${u.hostname}.`, loc(el));
      else if (u.protocol === "http:") c.add("link-http", `Insecure link to ${u.hostname}.`, loc(el));
    } catch {
      c.add("link-relative-or-local", `Link "${snippetOf(href, 60)}" does not parse as a URL.`, loc(el));
    }
    if (/^(click here|here|read more|more|link|this)$/i.test(text)) c.add("link-text-vague", `Link text "${text}".`, loc(el));
  });
  if (/unsub_center_url|set_user_to_unsubscribed_url|unsubscribe_link|unsubscribe_url/i.test(raw)) unsubFound = true;

  // ---------- preheader ----------
  const firstBodyHtml = ($("body").html() ?? "").slice(0, 3000);
  if (!/display\s*:\s*none/i.test(firstBodyHtml)) c.add("missing-preheader", "No hidden preheader found near the top of <body>.");

  // ---------- contrast ----------
  const bgOf = (el: AnyNode): string => {
    let cur: AnyNode | null = el;
    while (cur && (cur as Element).tagName) {
      const e = $(cur as Element);
      const st = parseStyle(e.attr("style"));
      const bg = st["background-color"] ?? (st.background && hexToRgb(st.background.split(/\s+/)[0]) ? st.background.split(/\s+/)[0] : undefined) ?? e.attr("bgcolor");
      if (bg && hexToRgb(bg)) return bg;
      cur = (cur as Element).parent;
    }
    return "#ffffff";
  };
  $("[style*='color']").each((_, el) => {
    const st = parseStyle($(el).attr("style"));
    if (!st.color || !hexToRgb(st.color)) return;
    if (/display:\s*none/.test($(el).attr("style") ?? "")) return;
    const own = $(el).clone().children().remove().end().text().trim();
    if (own.length < 2) return;
    const bg = bgOf(el);
    const ratio = contrast(st.color, bg);
    if (ratio === null) return;
    const px = Number(/^(\d+)/.exec(st["font-size"] ?? "16")?.[1] ?? 16);
    const bold = /bold|[6-9]00/.test(st["font-weight"] ?? "") || /^(h1|h2|h3|strong|b)$/i.test((el as Element).tagName);
    const large = px >= 24 || (px >= 19 && bold);
    const need = large ? 3 : 4.5;
    if (ratio < need) c.add("low-contrast", `${st.color} on ${bg} is ${ratio.toFixed(2)}:1 (needs ${need}:1).`, loc(el));
  });

  // ---------- merge fields ----------
  const families = dialects.filter((d) => ["ampscript", "liquid", "handlebars", "truvek-neutral"].includes(d));
  if (families.length > 1 && !(families.length === 2 && families.includes("truvek-neutral") && families.includes("liquid") && !/\{%/.test(raw))) {
    c.add("merge-mixed-dialects", `Template mixes ${families.join(" + ")}.`);
  }
  const pairs: [RegExp, RegExp, string][] = [
    [/\{%-?\s*if\b/g, /\{%-?\s*endif\b/g, "{% if %}"],
    [/\{%-?\s*for\b/g, /\{%-?\s*endfor\b/g, "{% for %}"],
    [/\{%-?\s*unless\b/g, /\{%-?\s*endunless\b/g, "{% unless %}"],
    [/\{\{#if\b/g, /\{\{\/if\}\}/g, "{{#if}}"],
    [/\{\{#each\b/g, /\{\{\/each\}\}/g, "{{#each}}"],
    [/%%\[/g, /\]%%/g, "%%[ ]%%"],
  ];
  for (const [open, close, name] of pairs) {
    const o = (raw.match(open) ?? []).length;
    const cl = (raw.match(close) ?? []).length;
    if (o !== cl) c.add("merge-unbalanced", `${name}: ${o} opening v ${cl} closing.`, regexEv(open, raw)[0]);
  }
  if (stage === "template") {
    const SYSTEM = /unsubscribe|unsub_center_url|profile_center_url|view_email_url|set_user_to|email_footer|open_tracking|preference|organization\.|subscriber_id|_url\b|_link\b/i;
    const noFallback: Evidence[] = [];
    for (const m of raw.matchAll(/\{\{\s*([^#/^!>{][^}|]*?)\s*\}\}/g)) {
      const expr = m[1];
      if (SYSTEM.test(expr) || /^(else|this|@index)$/.test(expr)) continue;
      const before = raw.slice(Math.max(0, (m.index ?? 0) - 400), m.index);
      if (new RegExp(`\\{\\{#if\\s+${expr.replace(/[.$]/g, "\\$&")}\\}\\}`).test(before)) continue;
      if (/href="[^"]*$/.test(before)) continue;
      noFallback.push({ line: lineAt(raw, m.index ?? 0), snippet: m[0] });
    }
    for (const m of raw.matchAll(/%%([A-Za-z][\w]*)%%/g)) {
      if (SYSTEM.test(m[1]) || /^(emailaddr|_subscribername|jobid|member_busname|member_addr|member_city|member_state|member_postalcode|member_country)$/i.test(m[1])) continue;
      noFallback.push({ line: lineAt(raw, m.index ?? 0), snippet: m[0] });
    }
    for (const ev of noFallback.slice(0, 5)) c.add("merge-no-fallback", "Personalisation without a default value.", ev);
  }

  // ---------- compliance ----------
  if (kind === "marketing") {
    if (!unsubFound) c.add("missing-unsubscribe", "No unsubscribe link or ESP unsubscribe tag found.");
    const footerText = visibleText.slice(-1500);
    const hasIdentity = /\b(pty\.?\s*ltd|ltd|limited|inc\.?|llc|gmbh|abn\s*\d|acn\s*\d|p\.?o\.?\s*box|street|st\b|road|rd\b|avenue|ave\b|suite|level\s*\d|\b(nsw|vic|qld|wa|sa|tas|act|nt)\s*\d{4}\b|\d{4,5}\b)/i.test(footerText);
    if (!hasIdentity) c.add("missing-sender-identification", "Footer does not appear to identify the sender (name, address).");
  }

  const findings = c.findings();
  const counts = { error: 0, warning: 0, info: 0 };
  for (const f of findings) counts[f.severity]++;
  const score = Math.max(0, 100 - counts.error * 15 - counts.warning * 5 - counts.info * 1);
  const pass = counts.error === 0;
  const summary = pass
    ? counts.warning
      ? `Sendable, with ${counts.warning} warning${counts.warning > 1 ? "s" : ""} worth fixing.`
      : "Clean. No blocking issues found."
    : `Not sendable: ${counts.error} blocking issue${counts.error > 1 ? "s" : ""} (${findings.filter((f) => f.severity === "error").map((f) => f.rule).join(", ")}).`;
  const autofixable = findings.some((f) => f.autofixable);
  const next_step = pass
    ? kind === "marketing"
      ? "Run Truvek Comply's check_message tool (https://truvek.io/comply/mcp, comply_check_message on https://truvek.io/mcp, or POST https://truvek.io/check) on the final subject and body with the audience's consent status. If it returns pass, call deliver_send_requirements when the app sends its own mail."
      : "Call deliver_send_requirements to confirm headers and the plain-text part before sending."
    : autofixable
      ? "Call design_autofix for the mechanical fixes, then fix the remaining errors (or recompile from a layout with design_compile) and lint again."
      : "Fix the errors listed (recompiling from a layout with design_compile avoids most of them) and lint again.";

  return {
    pass,
    score,
    ruleset_version: RULESET_VERSION,
    stage,
    kind,
    size_bytes: size,
    detected_dialects: dialects,
    counts,
    summary,
    findings,
    next_step,
  };
}
