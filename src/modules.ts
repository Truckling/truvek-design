import type { Brand, Button, Image, Module } from "./schema.js";
import { esc, inline, MergeRegistry, safeUrl } from "./text.js";

export interface Decision {
  id: string;
  what: string;
  why: string;
}

export interface Ctx {
  brand: Brand;
  reg: MergeRegistry;
  decisions: Map<string, Decision>;
  warnings: string[];
}

const PAD: Record<string, [number, number]> = { none: [0, 0], sm: [12, 24], md: [24, 32], lg: [40, 40] };

export function decide(ctx: Ctx, id: string, what: string, why: string) {
  if (!ctx.decisions.has(id)) ctx.decisions.set(id, { id, what, why });
}

const font = (stack: string) => stack.replace(/"/g, "'");

export const innerWidth = (ctx: Ctx, padding: string) => ctx.brand.container_width - 2 * PAD[padding][1];

function section(ctx: Ctx, m: { background?: string; padding: string; id?: string }, content: string, extraStyle = "") {
  const [v, h] = PAD[m.padding];
  const bg = m.background ?? ctx.brand.colors.surface;
  const cls = m.background ? "" : ' class="tv-surface"';
  if (m.background) {
    decide(
      ctx,
      "custom-bg-no-dark",
      "Sections with an explicit brand background keep that colour in dark mode.",
      "Inverting a deliberate brand colour usually breaks contrast with text or imagery placed on it; only neutral surfaces are remapped.",
    );
  }
  const idAttr = m.id ? ` id="${esc(m.id)}"` : "";
  return `<tr${idAttr}><td${cls} style="padding:${v}px ${h}px;background-color:${bg};${extraStyle}">${content}</td></tr>`;
}

function resolveSrc(ctx: Ctx, src: string): string {
  const p = /^placeholder:(\d+)x(\d+)$/i.exec(src.trim());
  if (p) {
    ctx.warnings.push(`Placeholder image ${p[1]}x${p[2]} must be replaced with a hosted asset before sending.`);
    return `https://placehold.co/${p[1]}x${p[2]}/png`;
  }
  if (/^data:/i.test(src)) throw new Error("data: URI images are blocked by Gmail and bloat the message. Host the image and pass an https URL.");
  if (/\.svg(\?|#|$)/i.test(src)) throw new Error(`SVG image "${src}" will not render in Gmail or Outlook. Export a PNG.`);
  return safeUrl(src, ctx.reg);
}

export function image(ctx: Ctx, img: Image, maxWidth: number, extraStyle = "", inColumn = false) {
  const w = Math.min(img.width, maxWidth);
  // An image that fills its column on desktop should fill the stacked column on mobile too.
  const fill = inColumn && w >= maxWidth;
  if (fill) {
    decide(
      ctx,
      "column-image-fill",
      "Images that fill a column get the tv-fill class, which lifts their max-width on mobile.",
      "Columns stack to full width on phones, but the inline max-width (needed so Outlook keeps the desktop size) would leave the image at its desktop column width, sitting to one side. Smaller images, like icons, keep their size.",
    );
  }
  const h = img.height ? Math.round((img.height * w) / img.width) : undefined;
  decide(
    ctx,
    "img-width-attr",
    "Every image gets a width attribute plus max-width:100% and height:auto.",
    "Outlook for Windows ignores CSS width and renders images at their natural pixel size; the attribute pins it, the CSS keeps it fluid on mobile.",
  );
  decide(
    ctx,
    "styled-alt-text",
    "Alt text inherits the body font, size and muted colour.",
    "Images are blocked by default in many Outlook and corporate setups; styled alt text keeps the email readable and on-brand instead of showing default Times New Roman.",
  );
  decide(
    ctx,
    "img-display-block",
    "Images are display:block with border:0.",
    "Inline images sit on the text baseline, which adds a 3 to 4px gap under them in Gmail and Outlook.com.",
  );
  const tag = `<img src="${resolveSrc(ctx, img.src)}" alt="${esc(img.alt)}" width="${w}"${h ? ` height="${h}"` : ""} style="display:block;width:100%;max-width:${w}px;height:auto;border:0;outline:none;text-decoration:none;font-family:${font(ctx.brand.fonts.body)};font-size:14px;line-height:1.4;color:${ctx.brand.colors.muted};${extraStyle}" class="tv-img${fill ? " tv-fill" : ""}">`;
  return img.href ? `<a href="${safeUrl(img.href, ctx.reg)}" target="_blank" style="text-decoration:none;">${tag}</a>` : tag;
}

function estimateButtonWidth(label: string) {
  return Math.max(160, Math.min(520, Math.round(label.length * 9.5 + 64)));
}

export function button(ctx: Ctx, b: Button, align: string, fullMobile = true) {
  const c = ctx.brand.colors;
  const bg = b.style === "secondary" ? c.secondary : c.primary;
  const fg = b.style === "secondary" ? c.secondary_text : c.primary_text;
  const href = safeUrl(b.href, ctx.reg);
  const label = esc(b.label);
  const w = estimateButtonWidth(b.label);
  const arc = Math.min(50, Math.round((ctx.brand.radius / 48) * 100));
  decide(
    ctx,
    "bulletproof-button",
    "Buttons are a VML roundrect for Outlook plus a padded <a> for everything else.",
    "Outlook for Windows uses Word to render HTML and drops padding and border-radius on links, leaving a thin text link. VML gives Outlook a real clickable shape; the whole button area stays tappable elsewhere.",
  );
  const vml = `<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${href}" style="height:48px;v-text-anchor:middle;width:${w}px;" arcsize="${arc}%" stroke="f" fillcolor="${bg}"><w:anchorlock/><center style="color:${fg};font-family:Arial,sans-serif;font-size:16px;font-weight:bold;">${label}</center></v:roundrect><![endif]-->`;
  const a = `<!--[if !mso]><!--><a href="${href}" target="_blank" class="tv-btn${fullMobile ? " tv-btn-full" : ""}" style="display:inline-block;background-color:${bg};color:${fg};font-family:${font(ctx.brand.fonts.body)};font-size:16px;font-weight:bold;line-height:20px;text-align:center;text-decoration:none;padding:14px 28px;border-radius:${ctx.brand.radius}px;mso-hide:all;">${label}</a><!--<![endif]-->`;
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${align}" style="margin:${align === "center" ? "0 auto" : "0"};"><tr><td>${vml}${a}</td></tr></table>`;
}

function heading(ctx: Ctx, text: string, size: number, align: string, color?: string) {
  return `<h2 class="tv-text" style="margin:0 0 12px;font-family:${font(ctx.brand.fonts.heading)};font-size:${size}px;line-height:1.25;font-weight:bold;color:${color ?? ctx.brand.colors.text};text-align:${align};mso-line-height-rule:exactly;">${inline(text, ctx.reg, { linkColor: ctx.brand.colors.link })}</h2>`;
}

function para(ctx: Ctx, text: string, align: string, color?: string, size = 16, cls = "tv-text") {
  return `<p class="${cls}" style="margin:0 0 16px;font-family:${font(ctx.brand.fonts.body)};font-size:${size}px;line-height:1.5;color:${color ?? ctx.brand.colors.text};text-align:${align};mso-line-height-rule:exactly;">${inline(text, ctx.reg, { linkColor: ctx.brand.colors.link })}</p>`;
}

/**
 * Hybrid ("spongy") columns: inline-block divs that wrap naturally on narrow
 * screens with no media query, wrapped in Outlook-only ghost tables because
 * Outlook ignores max-width and inline-block.
 */
function columnsBlock(ctx: Ctx, cells: string[], total: number, gutter = 16) {
  const n = cells.length;
  const colW = Math.floor(total / n);
  decide(
    ctx,
    "hybrid-columns",
    "Multi-column rows use hybrid inline-block columns inside Outlook ghost tables.",
    "Gmail's app ignores media queries on many accounts (non-Gmail addresses), so columns must stack without them. Outlook ignores max-width, so it gets fixed-width table cells instead.",
  );
  let out = `<!--[if mso]><table role="presentation" width="${total}" cellpadding="0" cellspacing="0" border="0"><tr><![endif]-->`;
  cells.forEach((cell, i) => {
    out += `<!--[if mso]><td width="${colW}" valign="top"><![endif]-->`;
    out += `<div class="tv-col" style="display:inline-block;width:100%;max-width:${colW}px;vertical-align:top;font-size:16px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:0 ${gutter / 2}px 16px;text-align:left;">${cell}</td></tr></table></div>`;
    out += `<!--[if mso]></td><![endif]-->`;
    void i;
  });
  out += `<!--[if mso]></tr></table><![endif]-->`;
  return out;
}

export function renderModule(ctx: Ctx, m: Module): string {
  const c = ctx.brand.colors;
  switch (m.type) {
    case "header": {
      const logo = m.logo ?? ctx.brand.logo;
      const parts: string[] = [];
      if (logo) parts.push(`<div style="display:inline-block;">${image(ctx, logo, innerWidth(ctx, m.padding), "margin:0 auto;")}</div>`);
      if (m.links?.length) {
        const links = m.links
          .map((l) => `<a href="${safeUrl(l.href, ctx.reg)}" target="_blank" style="color:${c.text};text-decoration:none;font-family:${font(ctx.brand.fonts.body)};font-size:14px;" class="tv-text">${esc(l.label)}</a>`)
          .join(`<span style="color:${c.muted};padding:0 8px;">&middot;</span>`);
        parts.push(`<div style="padding-top:${logo ? 12 : 0}px;">${links}</div>`);
      }
      return section(ctx, m, parts.join(""), `text-align:${m.align};`);
    }
    case "hero": {
      const iw = innerWidth(ctx, m.padding);
      const tc = m.text_color;
      let body = "";
      if (m.eyebrow) body += para(ctx, m.eyebrow.toUpperCase(), m.align, tc ?? c.muted, 13, "tv-muted");
      body += heading(ctx, m.headline, 30, m.align, tc);
      if (m.body) body += para(ctx, m.body, m.align, tc);
      if (m.button) body += button(ctx, m.button, m.align);
      const img = m.image ? `<div style="${m.image_position === "top" ? "padding-bottom:24px;" : "padding-top:24px;"}">${image(ctx, m.image, iw, m.align === "center" ? "margin:0 auto;" : "")}</div>` : "";
      return section(ctx, m, m.image_position === "top" ? img + body : body + img, `text-align:${m.align};`);
    }
    case "text": {
      let body = "";
      if (m.heading) body += heading(ctx, m.heading, 22, m.align);
      for (const p of m.body.split(/\n{2,}/)) body += para(ctx, p, m.align);
      return section(ctx, m, body);
    }
    case "button":
      return section(ctx, m, button(ctx, m.button, m.align, m.full_width_mobile), `text-align:${m.align};`);
    case "image": {
      const pad = m.full_bleed ? { ...m, padding: "none" as const } : m;
      let body = image(ctx, m.image, m.full_bleed ? ctx.brand.container_width : innerWidth(ctx, m.padding), "margin:0 auto;");
      if (m.caption) body += `<div style="padding-top:8px;">${para(ctx, m.caption, "center", c.muted, 13, "tv-muted")}</div>`;
      return section(ctx, pad, body, "text-align:center;");
    }
    case "columns": {
      const total = innerWidth(ctx, m.padding) + 16;
      const colW = Math.floor(total / m.columns.length) - 16;
      const cells = m.columns.map((col) => {
        let s = "";
        if (col.image) s += `<div style="padding-bottom:12px;">${image(ctx, col.image, colW, "", true)}</div>`;
        if (col.heading) s += heading(ctx, col.heading, 18, m.align);
        if (col.body) s += para(ctx, col.body, m.align, undefined, 15);
        if (col.button) s += button(ctx, col.button, m.align === "center" ? "center" : "left", false);
        return s;
      });
      return section(ctx, { ...m, padding: m.padding }, columnsBlock(ctx, cells, total), "font-size:0;text-align:center;padding-left:" + (PAD[m.padding][1] - 8) + "px;padding-right:" + (PAD[m.padding][1] - 8) + "px;");
    }
    case "product_grid": {
      const total = innerWidth(ctx, m.padding) + 16;
      const colW = Math.floor(total / m.per_row) - 16;
      let out = m.heading ? `<div style="font-size:16px;padding:0 8px;">${heading(ctx, m.heading, 22, "center")}</div>` : "";
      for (let i = 0; i < m.items.length; i += m.per_row) {
        const row = m.items.slice(i, i + m.per_row).map((it) => {
          let s = `<div style="padding-bottom:10px;">${image(ctx, { ...it.image, href: it.image.href ?? it.href }, colW, "", true)}</div>`;
          s += `<p class="tv-text" style="margin:0 0 4px;font-family:${font(ctx.brand.fonts.body)};font-size:15px;line-height:1.4;font-weight:bold;color:${c.text};">${inline(it.name, ctx.reg, { linkColor: c.link })}</p>`;
          if (it.price) s += `<p class="tv-muted" style="margin:0 0 8px;font-family:${font(ctx.brand.fonts.body)};font-size:15px;line-height:1.4;color:${c.muted};">${esc(it.price)}</p>`;
          s += `<a href="${safeUrl(it.href, ctx.reg)}" target="_blank" class="tv-link" style="font-family:${font(ctx.brand.fonts.body)};font-size:14px;font-weight:bold;color:${c.link};text-decoration:underline;">${esc(it.cta ?? "Shop now")}</a>`;
          return s;
        });
        out += columnsBlock(ctx, row, total);
      }
      return section(ctx, m, out, `font-size:0;text-align:center;padding-left:${PAD[m.padding][1] - 8}px;padding-right:${PAD[m.padding][1] - 8}px;`);
    }
    case "divider":
      return section(
        ctx,
        m,
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="tv-divider" style="border-top:1px solid ${m.color ?? c.border};font-size:1px;line-height:1px;height:1px;">&nbsp;</td></tr></table>`,
      );
    case "spacer":
      return `<tr><td${m.background ? "" : ' class="tv-surface"'} style="height:${m.height}px;line-height:${m.height}px;font-size:1px;background-color:${m.background ?? c.surface};">&nbsp;</td></tr>`;
    case "social": {
      const items = m.links
        .map((l) => {
          const href = safeUrl(l.href, ctx.reg);
          if (l.icon) {
            return `<td style="padding:0 6px;"><a href="${href}" target="_blank">${image(ctx, { ...l.icon, alt: l.icon.alt || l.network }, l.icon.width)}</a></td>`;
          }
          return `<td style="padding:0 8px;"><a href="${href}" target="_blank" class="tv-text" style="font-family:${font(ctx.brand.fonts.body)};font-size:14px;color:${c.text};text-decoration:underline;">${esc(l.network)}</a></td>`;
        })
        .join("");
      return section(
        ctx,
        m,
        `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${m.align}" style="margin:${m.align === "center" ? "0 auto" : "0"};"><tr>${items}</tr></table>`,
      );
    }
    case "footer": {
      ctx.reg.add("unsubscribe_url", null, true);
      const sm = (t: string) =>
        `<p class="tv-muted" style="margin:0 0 8px;font-family:${font(ctx.brand.fonts.body)};font-size:13px;line-height:1.5;color:${c.muted};text-align:${m.align};">${t}</p>`;
      let s = "";
      if (m.reason) s += sm(inline(m.reason, ctx.reg, { linkColor: c.muted }));
      s += sm(`${esc(m.company_name)}<br>${esc(m.address).replace(/\n/g, "<br>")}${m.contact ? `<br>${inline(m.contact, ctx.reg, { linkColor: c.muted })}` : ""}`);
      const links = [
        `<a href="{{unsubscribe_url}}" target="_blank" class="tv-muted" style="color:${c.muted};text-decoration:underline;">${esc(m.unsubscribe_label)}</a>`,
      ];
      if (m.preferences_url) links.push(`<a href="${safeUrl(m.preferences_url, ctx.reg)}" target="_blank" class="tv-muted" style="color:${c.muted};text-decoration:underline;">Manage preferences</a>`);
      for (const l of m.links ?? []) links.push(`<a href="${safeUrl(l.href, ctx.reg)}" target="_blank" class="tv-muted" style="color:${c.muted};text-decoration:underline;">${esc(l.label)}</a>`);
      s += sm(links.join(" &nbsp;|&nbsp; "));
      decide(
        ctx,
        "footer-identification",
        "Footer always carries sender name, address and a working unsubscribe link.",
        "Australia's Spam Act 2003 requires sender identification and a functional unsubscribe that is honoured within 5 working days; CAN-SPAM requires a postal address. Gmail and Yahoo bulk sender rules also require one-click unsubscribe headers (see deliver_send_requirements).",
      );
      return section(ctx, m, s);
    }
  }
}
