import * as cheerio from "cheerio";
import { lint, LintOptions, LintReport } from "./lint/index.js";

export interface AutofixResult {
  html: string;
  applied: { rule: string; change: string; count: number }[];
  remaining: LintReport;
}

/**
 * Deterministic, behaviour-preserving fixes only. Anything that needs
 * judgement (alt text wording, replacing flexbox, hosting images) is left for
 * the agent and stays in `remaining`.
 */
export function autofix(input: string, opts: LintOptions & { lang?: string; title?: string } = {}): AutofixResult {
  const applied = new Map<string, { rule: string; change: string; count: number }>();
  const note = (rule: string, change: string) => {
    const a = applied.get(rule) ?? { rule, change, count: 0 };
    a.count++;
    applied.set(rule, a);
  };

  const hadDoctype = /^\s*<!doctype html/i.test(input);
  const $ = cheerio.load(input);

  $("script").not('[type="application/ld+json" i]').each((_, el) => {
    $(el).remove();
    note("script-tag", "Removed <script> element.");
  });

  if (!$("html").attr("lang")) {
    $("html").attr("lang", opts.lang ?? "en");
    note("missing-lang", `Added lang="${opts.lang ?? "en"}" to <html>.`);
  }
  const head = $("head");
  if (!$("meta[charset]").length) {
    head.prepend('<meta charset="utf-8">');
    note("missing-meta", "Added <meta charset=\"utf-8\">.");
  }
  if (!$('meta[name="viewport"]').length) {
    head.append('<meta name="viewport" content="width=device-width,initial-scale=1">');
    note("missing-meta", "Added viewport meta.");
  }
  if (!$('meta[name="color-scheme"]').length) {
    head.append('<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">');
    note("missing-meta", "Added color-scheme meta (stops forced inversion in Apple Mail and Outlook apps).");
  }
  if (!$('meta[name="x-apple-disable-message-reformatting"]').length) {
    head.append('<meta name="x-apple-disable-message-reformatting">');
  }
  if (!$("title").text().trim() && opts.title) {
    $("title").remove();
    head.append($("<title></title>").text(opts.title));
    note("missing-title", "Added <title>.");
  }

  $("table").each((_, el) => {
    const t = $(el);
    if (!t.attr("role")) {
      t.attr("role", "presentation");
      note("table-no-role", 'Added role="presentation" to layout table.');
    }
    if (t.attr("cellpadding") === undefined) t.attr("cellpadding", "0");
    if (t.attr("cellspacing") === undefined) t.attr("cellspacing", "0");
    if (t.attr("border") === undefined) {
      t.attr("border", "0");
      note("table-no-reset", "Added cellpadding/cellspacing/border reset.");
    }
  });

  $("img").each((_, el) => {
    const img = $(el);
    const style = img.attr("style") ?? "";
    if (!/display\s*:\s*block/i.test(style)) {
      img.attr("style", `display:block;border:0;outline:none;text-decoration:none;${style}`);
      note("img-not-block", "Set display:block;border:0 on image.");
    }
  });

  let html = $.html();
  if (!hadDoctype) {
    html = "<!DOCTYPE html>\n" + html.replace(/^\s*<!doctype[^>]*>\s*/i, "");
    note("missing-doctype", "Added <!DOCTYPE html>.");
  }

  return { html, applied: [...applied.values()], remaining: lint(html, opts) };
}
