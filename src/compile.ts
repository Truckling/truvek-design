import { DIALECT_SPECS, NEUTRAL_MERGE } from "./dialects.js";
import { Ctx, decide, Decision, renderModule } from "./modules.js";
import { Dialect, Layout, LayoutInput, LayoutSchema, Module } from "./schema.js";
import { esc, MergeRegistry, plain } from "./text.js";

export interface CompileResult {
  html: string;
  text: string;
  subject: string;
  preheader: string | null;
  dialect: Dialect;
  size_bytes: number;
  gmail_clip_headroom_bytes: number;
  merge_fields: { field: string; fallback: string | null; used_in_link: boolean }[];
  required_data: string[];
  decisions: Decision[];
  warnings: string[];
  dialect_notes: string[];
  render_module?: string;
}

const GMAIL_CLIP = 102 * 1024;

function css(l: Layout) {
  const d = l.brand.dark;
  const w = l.brand.container_width;
  const webfont = l.brand.fonts.webfont_css_url ? `@import url('${l.brand.fonts.webfont_css_url.replace(/'/g, "")}');\n` : "";
  return `${webfont}:root{color-scheme:light dark;supported-color-schemes:light dark;}
body{margin:0!important;padding:0!important;width:100%!important;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;}
table,td{border-collapse:collapse;mso-table-lspace:0pt;mso-table-rspace:0pt;}
img{-ms-interpolation-mode:bicubic;border:0;outline:none;text-decoration:none;}
a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important;font-size:inherit!important;font-family:inherit!important;font-weight:inherit!important;line-height:inherit!important;}
u+#body a{color:inherit;text-decoration:none;font-size:inherit;font-family:inherit;font-weight:inherit;line-height:inherit;}
#MessageViewBody a{color:inherit;text-decoration:none;font-size:inherit;font-family:inherit;font-weight:inherit;line-height:inherit;}
@media screen and (max-width:${w + 20}px){
.tv-container{width:100%!important;}
.tv-col{max-width:100%!important;}
.tv-img{width:100%!important;height:auto!important;}
.tv-fill{max-width:100%!important;}
.tv-btn-full{display:block!important;}
}
@media (prefers-color-scheme:dark){
.tv-bg{background-color:${d.background}!important;}
.tv-surface{background-color:${d.surface}!important;}
.tv-surface .tv-text{color:${d.text}!important;}
.tv-surface .tv-muted{color:${d.muted}!important;}
.tv-surface a.tv-link{color:${d.link}!important;}
.tv-surface .tv-divider{border-top-color:${d.border}!important;}
}
[data-ogsc] .tv-surface .tv-text{color:${d.text}!important;}
[data-ogsc] .tv-surface .tv-muted{color:${d.muted}!important;}
[data-ogsc] .tv-surface a.tv-link{color:${d.link}!important;}
[data-ogsb] .tv-surface{background-color:${d.surface}!important;}
[data-ogsb] .tv-bg{background-color:${d.background}!important;}`;
}

function preheaderBlock(text: string | undefined) {
  if (!text) return "";
  // Pad with zero-width non-joiners so clients don't pull body copy into the preview.
  const filler = "&#847;&zwnj;&nbsp;".repeat(60);
  return `<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${esc(text)}${filler}</div>`;
}

function textPart(l: Layout): string {
  const out: string[] = [];
  const line = (s?: string) => s && out.push(plain(s));
  for (const m of l.sections as Module[]) {
    switch (m.type) {
      case "header":
        m.links?.forEach((x) => out.push(`${x.label}: ${x.href}`));
        break;
      case "hero":
        line(m.eyebrow);
        line(m.headline.toUpperCase());
        line(m.body);
        if (m.button) out.push(`${m.button.label}: ${m.button.href}`);
        break;
      case "text":
        line(m.heading?.toUpperCase());
        line(m.body);
        break;
      case "button":
        out.push(`${m.button.label}: ${m.button.href}`);
        break;
      case "image":
        if (m.image.href) out.push(`${m.image.alt || "View"}: ${m.image.href}`);
        line(m.caption);
        break;
      case "columns":
        m.columns.forEach((c) => {
          line(c.heading?.toUpperCase());
          line(c.body);
          if (c.button) out.push(`${c.button.label}: ${c.button.href}`);
        });
        break;
      case "product_grid":
        line(m.heading?.toUpperCase());
        m.items.forEach((i) => out.push(`${i.name}${i.price ? ` (${i.price})` : ""}: ${i.href}`));
        break;
      case "divider":
        out.push("----------");
        break;
      case "social":
        out.push(m.links.map((x) => `${x.network}: ${x.href}`).join("\n"));
        break;
      case "footer":
        line(m.reason);
        out.push(`${m.company_name}\n${m.address}${m.contact ? `\n${m.contact}` : ""}`);
        out.push(`${m.unsubscribe_label}: {{unsubscribe_url}}`);
        if (m.preferences_url) out.push(`Manage preferences: ${m.preferences_url}`);
        break;
    }
  }
  return out.filter(Boolean).join("\n\n") + "\n";
}

function toDialect(s: string, dialect: Dialect): string {
  const spec = DIALECT_SPECS[dialect];
  if (dialect === "app") return s;
  return s.replace(NEUTRAL_MERGE, (_m, f: string, fb?: string) => {
    if (f === "unsubscribe_url") return spec.unsubscribeUrl;
    const fallback = (fb ?? "").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"');
    return spec.mergeField(f, fallback);
  });
}

/** Typed render module for apps that send their own email (Resend, SES, Postmark, Nodemailer). */
function renderModule_(html: string, text: string, subject: string, fields: CompileResult["merge_fields"], kind: string) {
  const dataType = fields.map((f) => `  ${JSON.stringify(f.field)}${f.fallback !== null && f.field !== "unsubscribe_url" ? "?" : ""}: string | number | null;`).join("\n");
  return `// Generated by Truvek Design. Do not hand-edit; recompile the layout instead.
// Every value is HTML-escaped and link values must be http(s), mailto: or tel:.
export type EmailData = {
${dataType}
};

const HTML = ${JSON.stringify(html)};
const TEXT = ${JSON.stringify(text)};
const SUBJECT = ${JSON.stringify(subject)};
const MARKETING = ${kind === "marketing"};
const MERGE = /\\{\\{\\s*([a-zA-Z_][\\w.]*)\\s*(?:\\|\\s*([^}]*?))?\\s*\\}\\}/g;

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const unescapeFallback = (s: string) =>
  s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function value(data: Record<string, unknown>, field: string, fallback: string | undefined): string {
  const raw = data[field];
  const str = raw === undefined || raw === null || String(raw).trim() === "" ? undefined : String(raw);
  if (str === undefined) {
    if (fallback === undefined) throw new Error(\`Missing required email field "\${field}" and no fallback is defined.\`);
    return unescapeFallback(fallback);
  }
  if (/^(undefined|null|NaN|\\[object Object\\]|Invalid Date)$/.test(str)) {
    throw new Error(\`Field "\${field}" rendered as "\${str}". Fix the data before sending.\`);
  }
  return str;
}

// Where does a merge token sit? Whole link (validate scheme), part of a URL (percent-encode) or plain copy.
function context(tpl: string, offset: number): "url" | "url_part" | "text" {
  const before = tpl.slice(Math.max(0, offset - 2000), offset);
  const attr = /(?:href|src)="([^"]*)$/.exec(before);
  if (attr) return attr[1] === "" ? "url" : "url_part";
  return /https?:\\/\\/\\S*$/.test(before) ? "url_part" : "text";
}

export function render(data: EmailData): { subject: string; html: string; text: string } {
  const d = data as unknown as Record<string, unknown>;
  if (MARKETING && !d.unsubscribe_url) {
    throw new Error("Marketing email requires unsubscribe_url (Spam Act 2003; Gmail and Yahoo bulk sender rules).");
  }
  const sub = (tpl: string, escape: boolean) =>
    tpl.replace(MERGE, (_m, f: string, fb: string | undefined, offset: number) => {
      const v = value(d, f, fb);
      const ctx = context(tpl, offset);
      if (ctx === "url" && !/^(https?:\\/\\/|mailto:|tel:)/i.test(v)) {
        throw new Error(\`Field "\${f}" is used as a link and must be an absolute http(s), mailto: or tel: URL.\`);
      }
      const out = ctx === "url_part" ? encodeURIComponent(v) : v;
      return escape ? escapeHtml(out) : out;
    });
  return { subject: sub(SUBJECT, false), html: sub(HTML, true), text: sub(TEXT, false) };
}
`;
}

export function compile(input: LayoutInput, dialect: Dialect = "app"): CompileResult {
  const layout = LayoutSchema.parse(input);
  const reg = new MergeRegistry();
  const ctx: Ctx = { brand: layout.brand, reg, decisions: new Map(), warnings: [] };
  const kind = layout.meta.kind;

  const hasFooter = layout.sections.some((s) => s.type === "footer");
  if (kind === "marketing" && !hasFooter) {
    throw new Error(
      "Marketing emails need a footer module (company_name, address, unsubscribe). Australia's Spam Act 2003 requires sender identification and a functional unsubscribe; Gmail and Yahoo reject bulk mail without unsubscribe.",
    );
  }

  const rows = layout.sections.map((m) => renderModule(ctx, m)).join("\n");
  const w = layout.brand.container_width;
  const lang = esc(layout.meta.lang);
  const title = esc(layout.meta.title ?? layout.meta.subject);

  decide(ctx, "ghost-container", `Content sits in a ${w}px Outlook ghost table around a fluid max-width table.`, "Outlook ignores max-width on tables and divs. Without the ghost table the email stretches to the full reading pane.");
  decide(ctx, "word-wrap", "The container sets word-break:break-word and overflow-wrap:break-word, which every text block inherits.", "A long unbroken string (a merge tag before render, a long name, a URL, a compound word) otherwise pushes the email wider than a phone screen and forces sideways scrolling. Clients that ignore these properties fall back to normal wrapping.");
  decide(ctx, "role-presentation", "All layout tables carry role=\"presentation\".", "Screen readers otherwise announce every layout table with rows and columns, which makes the email unusable for blind readers.");
  decide(ctx, "dark-mode", "Neutral surfaces and text remap under prefers-color-scheme and Outlook.com's data-ogsc/ogsb attributes; brand-coloured sections are left alone.", "Without explicit dark styles, Apple Mail and Outlook apps auto-invert colours, which commonly produces dark text on dark backgrounds and haloed logos.");
  decide(ctx, "preheader", "Preheader is hidden text padded with zero-width characters.", "Without padding, clients pull the first visible text (often 'View in browser' or alt text) into the inbox preview.");
  decide(ctx, "inline-styles", "Every visual style is inline; the <style> block only carries progressive enhancements.", "Some clients (Gmail with non-Google accounts, older Android, many webmail) drop or partially support <style>. Inline styles are the only universally honoured CSS.");
  decide(ctx, "plain-text", "A matching text/plain part is generated from the same layout.", "Multipart messages with a real text alternative score better with spam filters and serve plain-text-only readers.");

  let html = `<!DOCTYPE html>
<html lang="${lang}" dir="ltr" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no,address=no,email=no,date=no,url=no">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${title}</title>
<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->
<style>
${css(layout)}
</style>
</head>
<body id="body" class="tv-bg" style="margin:0;padding:0;word-spacing:normal;background-color:${layout.brand.colors.background};">
<div role="article" aria-roledescription="email" aria-label="${title}" lang="${lang}" dir="ltr" class="tv-bg" style="background-color:${layout.brand.colors.background};">
${preheaderBlock(layout.meta.preheader)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="tv-bg" style="background-color:${layout.brand.colors.background};"><tr><td align="center" style="padding:0;">
<!--[if mso]><table role="presentation" width="${w}" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" class="tv-container" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:${w}px;margin:0 auto;word-break:break-word;overflow-wrap:break-word;">
${rows}
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</div>
</body>
</html>`;

  const text = textPart(layout);
  const subject = layout.meta.subject;
  for (const m of subject.matchAll(NEUTRAL_MERGE)) reg.add(m[1], m[2] ?? null, false);
  if (layout.meta.preheader) for (const m of layout.meta.preheader.matchAll(NEUTRAL_MERGE)) reg.add(m[1], m[2] ?? null, false);

  const merge_fields = reg.fields().map((f) => ({ field: f.field, fallback: f.fallback, used_in_link: f.inHref }));
  for (const f of merge_fields) {
    if (f.fallback === null && f.field !== "unsubscribe_url" && !f.used_in_link) {
      ctx.warnings.push(`Merge field "${f.field}" has no fallback. If the value is empty the reader sees a gap (e.g. "Hi ,"). Write {{${f.field}|fallback}}.`);
    }
  }

  const neutralHtml = html;
  html = toDialect(html, dialect);
  const dialectText = toDialect(text, dialect);
  const size = Buffer.byteLength(html, "utf8");
  if (size > GMAIL_CLIP * 0.85) ctx.warnings.push(`HTML is ${size} bytes; Gmail clips messages over ~102 KB and hides the rest (including the unsubscribe link).`);

  const result: CompileResult = {
    html,
    text: dialectText,
    subject: toDialect(subject, dialect),
    preheader: layout.meta.preheader ? toDialect(layout.meta.preheader, dialect) : null,
    dialect,
    size_bytes: size,
    gmail_clip_headroom_bytes: GMAIL_CLIP - size,
    merge_fields,
    required_data: merge_fields.filter((f) => f.fallback === null).map((f) => f.field),
    decisions: [...ctx.decisions.values()],
    warnings: [...new Set(ctx.warnings)],
    dialect_notes: DIALECT_SPECS[dialect].notes,
  };
  if (dialect === "app") result.render_module = renderModule_(neutralHtml, text, subject, merge_fields, kind);
  return result;
}
