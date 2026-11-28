import { NEUTRAL_MERGE } from "./dialects.js";

export const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const SAFE_URL = /^(https:\/\/|http:\/\/|mailto:|tel:|\{\{)/i;

export interface MergeUse {
  field: string;
  fallback: string | null;
  inHref: boolean;
}

/** Collects merge fields as the compiler encounters them. */
export class MergeRegistry {
  uses: MergeUse[] = [];
  add(field: string, fallback: string | null, inHref: boolean) {
    this.uses.push({ field, fallback, inHref });
  }
  fields() {
    const map = new Map<string, MergeUse>();
    for (const u of this.uses) {
      const prev = map.get(u.field);
      map.set(u.field, {
        field: u.field,
        fallback: prev?.fallback ?? u.fallback,
        inHref: (prev?.inHref ?? false) || u.inHref,
      });
    }
    return [...map.values()];
  }
}

/**
 * Validate and escape a URL for an href/src attribute. Merge fields pass
 * through untouched (they are rewritten per dialect later).
 */
export function safeUrl(raw: string, reg: MergeRegistry): string {
  const v = raw.trim();
  if (!SAFE_URL.test(v)) {
    throw new Error(
      `Unsafe or relative URL "${v}". Email links must be absolute (https://), mailto:, tel:, or a merge field.`,
    );
  }
  NEUTRAL_MERGE.lastIndex = 0;
  for (const m of v.matchAll(NEUTRAL_MERGE)) reg.add(m[1], m[2] ?? null, true);
  return esc(v).replace(/&#39;/g, "'");
}

/**
 * Render the tiny inline markup subset: **bold**, [text](url), \n, and
 * {{field|fallback}} merge fields. Everything else is escaped.
 */
export function inline(
  raw: string,
  reg: MergeRegistry,
  opts: { linkColor: string; fontFamily?: string } ,
): string {
  const merges: string[] = [];
  let s = raw.replace(NEUTRAL_MERGE, (_m, f: string, fb?: string) => {
    reg.add(f, fb ?? null, false);
    merges.push(fb === undefined ? `{{${f}}}` : `{{${f}|${fb}}}`);
    return `\u0000${merges.length - 1}\u0000`;
  });
  s = esc(s);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, text: string, href: string) => {
    const decoded = href.replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"');
    const restored = decoded.replace(/\u0000(\d+)\u0000/g, (_x, i) => merges[Number(i)]);
    const url = safeUrl(restored, reg);
    return `<a href="${url}" target="_blank" class="tv-link" style="color:${opts.linkColor};text-decoration:underline;">${text}</a>`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/\r?\n/g, "<br>");
  s = s.replace(/\u0000(\d+)\u0000/g, (_x, i) => esc(merges[Number(i)]).replace(/&#39;/g, "'").replace(/&quot;/g, '"'));
  return s;
}

/** Plain-text rendering of the same markup (for the text/plain MIME part). */
export function plain(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "$1 ($2)")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .trim();
}
