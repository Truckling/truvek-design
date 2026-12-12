import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z, ZodError } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { autofix } from "./autofix.js";
import { extractBrand } from "./brand.js";
import { compile } from "./compile.js";
import { PROVIDERS, sendRequirements } from "./deliver.js";
import { DIALECT_SPECS } from "./dialects.js";
import { checkDns, normaliseDomain, publicDns, type DnsLookup } from "./dns.js";
import { MAX_FILE_CHARS, MAX_FILES, scanCode, validateFiles } from "./scan.js";
import { GUIDE_TOPICS, GUIDES } from "./knowledge.js";
import { lint, type Finding, type LintReport } from "./lint/index.js";
import { RULES, RULESET_VERSION } from "./lint/rules.js";
import { DIALECTS, LayoutSchema } from "./schema.js";

export const VERSION = "0.1.0";

const MODULE_CATALOGUE = [
  { type: "header", use_when: "Logo strip, optional 1 to 4 nav links." },
  { type: "hero", use_when: "Lead band: optional image, eyebrow, headline, body, one CTA." },
  { type: "text", use_when: "Paragraph copy with optional heading. Blank line splits paragraphs." },
  { type: "button", use_when: "A standalone call to action. Rendered as a VML + HTML bulletproof button." },
  { type: "image", use_when: "Single image, optionally full bleed, optional caption." },
  { type: "columns", use_when: "2 or 3 side-by-side blocks (features, USPs). Stacks on mobile without media queries." },
  { type: "product_grid", use_when: "Product tiles, 2 or 3 per row, image + name + price + link." },
  { type: "divider", use_when: "Thin horizontal rule." },
  { type: "spacer", use_when: "Vertical space in px." },
  { type: "social", use_when: "Social links (hosted PNG icons or text links)." },
  { type: "footer", use_when: "Required for marketing: sender name, address, reason, unsubscribe, preferences." },
];

/**
 * Every Truvek tool (Design and Comply) returns the same envelope first:
 *   verdict    pass, review or block for checks; info for reference tools
 *   findings   [{ rule, title, scope, line, fix, ...detail }]
 *   next_tool  the tool to call next, or null at the end of the loop
 * A next tool on another Truvek server comes with next_tool_server (its MCP URL).
 * The combined endpoint (https://truvek.io/mcp) rewrites these to its own names.
 */
export const COMPLY_MCP = "https://truvek.io/comply/mcp";
type Verdict = "pass" | "review" | "block" | "info";
type Next = { tool: string | null; server?: string };

const envelope = (verdict: Verdict, findings: unknown[], next: Next, data: Record<string, unknown> = {}) => {
  const { findings: _drop, ...rest } = data;
  return { verdict, findings, next_tool: next.tool, ...(next.server ? { next_tool_server: next.server } : {}), ...rest };
};

const ok = (verdict: Verdict, findings: unknown[], next: Next, data: Record<string, unknown> = {}) => {
  const body = envelope(verdict, findings, next, data);
  return { content: [{ type: "text" as const, text: JSON.stringify(body, null, 2) }], structuredContent: body };
};

const fail = (message: string, details: unknown, next: Next = { tool: null }) => ({
  isError: true,
  content: [{ type: "text" as const, text: JSON.stringify({ ...envelope("info", [], next), error: message, details }, null, 2) }],
});

/** Standard finding fields first (scope is the rule's category, line the first evidence line), then the detail. */
export const standardFindings = (findings: Finding[]) =>
  findings.map(({ rule, title, fix, ...detail }) => ({ rule, title, scope: detail.category, line: detail.evidence?.[0]?.line ?? null, fix, ...detail }));

export const verdictOf = (report: LintReport): Verdict => (report.counts.error ? "block" : report.counts.warning ? "review" : "pass");

/** Same order as the lint report's next_step prose: autofix, fix by hand, then Comply, then sending. */
export function nextAfterLint(report: LintReport, kind: "marketing" | "transactional", fixTool = "design_lint"): Next {
  if (!report.pass) return { tool: report.findings.some((f) => f.autofixable && f.severity === "error") ? "design_autofix" : fixTool };
  return kind === "marketing" ? { tool: "check_message", server: COMPLY_MCP } : { tool: "deliver_send_requirements" };
}

function zodIssues(e: ZodError) {
  return e.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
}

export function createServer(dns: DnsLookup = publicDns()) {
  const server = new McpServer(
    { name: "truvek-design", version: VERSION },
    {
      instructions: `Truvek Design turns an email screenshot, Figma frame or brief into inbox-proof HTML for any CRM, and lints any email HTML with explained, client-specific findings.
Use it whenever you are about to write, generate, edit, review or send HTML email, including inside a CRM or app you are building. Do not hand-write email HTML: describe a layout and compile it.
Typical loop: design_get_guide("screenshot-to-layout") -> design_get_schema -> (design_extract_brand) -> design_compile -> fix findings -> design_compile until lint.pass is true -> deliver_send_requirements and deliver_check_dns if the app sends its own mail, and deliver_scan_comms_code on the code that sends it.
For existing HTML: design_lint -> design_autofix -> fix remaining findings -> design_lint stage=rendered on a sample render.`,
    },
  );

  server.registerTool(
    "design_get_guide",
    {
      title: "Email build guide",
      description: `Procedural guidance on where generated email breaks and how to avoid it. Call "screenshot-to-layout" before converting any image or Figma design, and "sending-from-your-app" when the CRM sends via Resend, SES, Postmark, SendGrid or Nodemailer. Topics: ${GUIDE_TOPICS.join(", ")}.`,
      inputSchema: { topic: z.enum(GUIDE_TOPICS as [string, ...string[]]) },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ topic }) => ok("info", [], { tool: topic === "sending-from-your-app" ? "deliver_send_requirements" : "design_get_schema" }, { topic, guide: GUIDES[topic] }),
  );

  server.registerTool(
    "design_get_schema",
    {
      title: "Layout schema and module catalogue",
      description:
        "Returns the JSON Schema for a Truvek email layout, the module catalogue, supported sending dialects and a worked example. Call once before your first design_compile.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () =>
      ok("info", [], { tool: "design_compile" }, {
        layout_json_schema: zodToJsonSchema(LayoutSchema, { name: "TruvekLayout", $refStrategy: "none" }),
        modules: MODULE_CATALOGUE,
        dialects: Object.values(DIALECT_SPECS).map((d) => ({ id: d.id, label: d.label, platforms: d.platforms })),
        text_markup: "Text props accept **bold**, [link text](https://url), \\n line breaks and {{field|fallback}} merge fields. Everything else is escaped.",
        example: {
          meta: { subject: "{{first_name|Hey}}, your order is on its way", preheader: "Track it any time from your account.", kind: "transactional", lang: "en-AU" },
          brand: { colors: { primary: "#1E4D3A" } },
          sections: [
            { type: "header" },
            { type: "hero", headline: "It's on the way, {{first_name|friend}}", body: "Order {{order_number|}} left our warehouse today.", button: { label: "Track order", href: "{{tracking_url|https://example.com/account}}" } },
            { type: "footer", company_name: "Example Pty Ltd", address: "1 Example St, Brisbane QLD 4000" },
          ],
        },
      }),
  );

  server.registerTool(
    "design_extract_brand",
    {
      title: "Extract brand tokens from the user's own site",
      description:
        "Fetches a public https page and returns likely brand colours, font stack and logo candidates to use as layout.brand. Use it on the USER'S OWN site to re-skin a layout traced from a competitor screenshot. Never use a competitor's brand.",
      inputSchema: { url: z.string().url().describe("The user's own website, https only.") },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ url }) => {
      try {
        return ok("info", [], { tool: "design_compile" }, { ...(await extractBrand(url)) });
      } catch (e) {
        return fail(`Could not extract brand: ${(e as Error).message}`, { hint: "Ask the user for their primary colour, logo URL and font instead." }, { tool: "design_compile" });
      }
    },
  );

  server.registerTool(
    "design_compile",
    {
      title: "Compile layout to inbox-proof email",
      description:
        "Compiles a Truvek layout into email HTML, a plain-text part and (for dialect 'app') a TypeScript render() module, then lints the result. Handles Outlook VML buttons, ghost tables, hybrid mobile columns, dark mode, preheader padding, accessibility and ESP-specific merge/unsubscribe tags. Returns decisions explaining every rendering choice. Use this instead of writing email HTML by hand. Dialects: app (Resend/SES/Postmark/Nodemailer), handlebars (SendGrid/Mailgun), sfmc, braze, klaviyo, shopify. This tool sends nothing anywhere. For marketing layouts, its response may recommend calling Truvek Comply's comply_check_message, a separate service on truvek.io (https://truvek.io/mcp or https://truvek.io/comply/mcp), with the message subject, plain text and the audience's consent status. That call is the agent's choice and only happens if the agent makes it.",
      inputSchema: {
        layout: z.record(z.unknown()).describe("A Truvek layout. Call design_get_schema for the shape."),
        dialect: z.enum(DIALECTS).default("app"),
        include_html: z.boolean().default(true).describe("Set false in fix loops to save context; HTML size and lint still returned."),
        verbosity: z.enum(["full", "compact"]).default("full").describe("compact omits per-finding reasoning to save tokens."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ layout, dialect, include_html, verbosity }) => {
      try {
        const r = compile(layout as never, dialect);
        const kind = (layout as { meta?: { kind?: "marketing" | "transactional" } }).meta?.kind ?? "marketing";
        const report = lint(r.html, { stage: "template", kind, verbosity });
        const comply = kind === "marketing" ? "Then run Truvek Comply's check_message tool (https://truvek.io/comply/mcp, comply_check_message on https://truvek.io/mcp, or POST https://truvek.io/check) on the subject and plain text with the audience's consent status. " : "";
        const out = {
          ...r,
          html: include_html ? r.html : undefined,
          render_module: include_html ? r.render_module : r.render_module ? "(omitted: include_html=false)" : undefined,
          lint: { ...report, findings: undefined, findings_note: "Findings are in the top-level findings list." },
          dialect_verified: DIALECT_SPECS[dialect].verified,
          next_step: report.pass
            ? r.warnings.length
              ? "Resolve the warnings (placeholders, missing fallbacks), then hand the HTML to the sending platform."
              : dialect === "app"
                ? `Save render_module into the app. ${comply}Call deliver_send_requirements for header and unsubscribe code.`
                : `Paste the HTML into the ESP as a custom HTML template and send a test to a seed list. ${comply}`.trim()
            : "Fix the lint errors in the layout and compile again.",
        };
        return ok(verdictOf(report), standardFindings(report.findings), nextAfterLint(report, kind, "design_compile"), out);
      } catch (e) {
        if (e instanceof ZodError) {
          return fail("Layout does not match the schema.", { issues: zodIssues(e), hint: "Call design_get_schema for the exact shape." }, { tool: "design_get_schema" });
        }
        return fail((e as Error).message, undefined, { tool: "design_get_schema" });
      }
    },
  );

  server.registerTool(
    "design_lint",
    {
      title: "Lint email HTML",
      description: `Checks any email HTML (hand-written, AI-generated, from an ESP or a CRM) against ${Object.keys(RULES).length} rules covering Outlook, Gmail, mobile, dark mode, accessibility, merge tags, links, images, deliverability, Spam Act basics and code-generation leftovers (unrendered \${}, 'undefined', JSX attributes, Tailwind classes, localhost links). Every finding includes rule id, line, affected clients, why it matters and the fix. Use stage=rendered on the exact HTML a recipient would get.`,
      inputSchema: {
        html: z.string().min(1),
        stage: z.enum(["template", "rendered"]).default("template"),
        kind: z.enum(["marketing", "transactional"]).default("marketing"),
        verbosity: z.enum(["full", "compact"]).default("full"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ html, stage, kind, verbosity }) => {
      const report = lint(html, { stage, kind, verbosity });
      return ok(verdictOf(report), standardFindings(report.findings), nextAfterLint(report, kind), { ...report });
    },
  );

  server.registerTool(
    "design_autofix",
    {
      title: "Apply safe mechanical fixes",
      description:
        "Applies deterministic fixes that never change how the email looks in good clients (doctype, lang, meta tags, role=presentation, table resets, display:block images, removing scripts) and returns the fixed HTML with the remaining lint findings that need judgement.",
      inputSchema: {
        html: z.string().min(1),
        lang: z.string().optional().describe("e.g. en-AU"),
        title: z.string().optional().describe("Usually the subject line."),
        kind: z.enum(["marketing", "transactional"]).default("marketing"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ html, lang, title, kind }) => {
      const r = autofix(html, { lang, title, kind, verbosity: "compact" });
      return ok(verdictOf(r.remaining), standardFindings(r.remaining.findings), { tool: "design_lint" }, { ...r, remaining: { ...r.remaining, findings: undefined } });
    },
  );

  server.registerTool(
    "design_explain_rule",
    {
      title: "Explain a lint rule",
      description: "Full reasoning, affected clients, fix and examples for a rule id from design_lint. Omit rule_id to list every rule.",
      inputSchema: { rule_id: z.string().optional() },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ rule_id }) => {
      if (!rule_id) {
        return ok("info", [], { tool: "design_lint" }, {
          ruleset_version: RULESET_VERSION,
          rules: Object.values(RULES).map((r) => ({ id: r.id, title: r.title, severity: r.severity, category: r.category })),
        });
      }
      const r = RULES[rule_id];
      return r
        ? ok("info", [], { tool: "design_lint" }, { ruleset_version: RULESET_VERSION, ...r })
        : fail(`Unknown rule "${rule_id}". Call design_explain_rule with no rule_id to list them.`, { known: Object.keys(RULES) }, { tool: "design_explain_rule" });
    },
  );

  server.registerTool(
    "deliver_send_requirements",
    {
      title: "Headers, unsubscribe endpoint and send code for your provider",
      description:
        "For CRMs that send through Resend, SES, Postmark, SendGrid, Nodemailer or Mailgun directly. Returns required headers (List-Unsubscribe, RFC 8058 one-click), a signed one-click unsubscribe endpoint, provider send code using the compiled render() module, authentication and suppression requirements, and a pre-send checklist.",
      inputSchema: {
        provider: z.enum(PROVIDERS),
        kind: z.enum(["marketing", "transactional"]).default("marketing"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ provider, kind }) => ok("info", [], { tool: "deliver_check_dns" }, { ...sendRequirements(provider, kind) }),
  );

  server.registerTool(
    "deliver_check_dns",
    {
      title: "Check a sending domain's SPF, DKIM, DMARC and MX records",
      description:
        "Reads the public DNS of the domain you send from and reports what will stop Gmail, Yahoo and Outlook accepting its mail: missing or broken SPF (including the 10-lookup limit), missing or weak DMARC, DKIM keys at the provider's selector, MX records, and marketing sent from the main domain. Reads DNS only; it never contacts the domain's servers or sends mail.",
      inputSchema: {
        domain: z.string().min(3).max(253).describe("The domain in your From address, such as mail.example.com."),
        kind: z.enum(["marketing", "transactional"]).default("marketing"),
        dkim_selectors: z.array(z.string().max(63)).max(5).default([]).describe("The DKIM selector your provider gave you, if you know it (SES and Postmark use per-account selectors)."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ domain, kind, dkim_selectors }) => {
      const d = normaliseDomain(domain);
      if (typeof d !== "string") return fail(d.error, { domain }, { tool: "deliver_check_dns" });
      try {
        const r = await checkDns(d, { kind, dkim_selectors }, dns);
        const { verdict, findings, ...data } = r;
        return ok(verdict, findings, { tool: verdict === "pass" ? null : "deliver_check_dns" }, data);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code ?? "unknown";
        return fail(`DNS lookup for ${d} failed (${code}). Retry in a minute; if it keeps failing, the domain's name servers may be down.`, { domain: d }, { tool: "deliver_check_dns" });
      }
    },
  );

  server.registerTool(
    "deliver_scan_comms_code",
    {
      title: "Scan sending code for leaked keys and missing safeguards",
      description:
        "Scans the source and config files you pass in for email and SMS sending risks. Blocks on hardcoded Resend, SendGrid, AWS, Postmark, Mailgun, Brevo or Twilio keys, provider keys exposed to browsers through NEXT_PUBLIC_, VITE_ and similar prefixes, and .env files missing from .gitignore. Flags for review send calls with no suppression check, no idempotency key, or no bounce and complaint webhook. Pass file contents, not paths: the server cannot read your disk. JS/TS and Python code, plus .json, .yml, .toml, .ini, .env* and .gitignore. Found keys are masked in the response. The send-code checks match patterns in the files passed in only, so a guard in another file is not seen. Nothing is stored.",
      inputSchema: {
        files: z
          .array(
            z.object({
              path: z.string().min(1).max(300).describe("Path from the project root, such as src/lib/email.ts. Used to report findings and spot client files."),
              content: z.string().max(MAX_FILE_CHARS).describe("The file's full text."),
            }),
          )
          .min(1)
          .max(MAX_FILES)
          .describe("The files that send mail or SMS, hold provider config, or handle provider webhooks, plus .gitignore. Up to 50 files and 1,000,000 characters per call."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ files }) => {
      const problem = validateFiles(files);
      if (problem) return fail(problem, { files: files.length }, { tool: "deliver_scan_comms_code" });
      const { verdict, findings, ...data } = scanCode(files);
      return ok(verdict, findings, { tool: verdict === "pass" ? null : "deliver_scan_comms_code" }, data);
    },
  );

  return server;
}
