import type { Dialect } from "./schema.js";

/**
 * Merge-field and unsubscribe syntax per sending platform.
 *
 * Neutral authoring syntax: {{field|fallback}}. The compiler rewrites it into
 * the target dialect so agents never hand-write AMPscript or Liquid (the most
 * common source of "Hi ," and broken unsubscribe links in generated CRMs).
 *
 * `verified` records where the syntax was checked against vendor docs, so the
 * agent can tell the user how much to trust it.
 */
export interface DialectSpec {
  id: Dialect;
  label: string;
  platforms: string[];
  mergeField: (field: string, fallback: string) => string;
  unsubscribeUrl: string;
  notes: string[];
  verified: { source: string; checked: string };
}

const quoteSingle = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
const quoteDouble = (s: string) => s.replace(/"/g, '""');
const escHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const BRAZE_STANDARD = new Set([
  "first_name",
  "last_name",
  "email_address",
  "country",
  "city",
  "language",
  "gender",
  "phone_number",
  "date_of_birth",
  "user_id",
  "time_zone",
]);
const KLAVIYO_STANDARD = new Set(["first_name", "last_name", "email", "phone_number", "organization", "title"]);

export const DIALECT_SPECS: Record<Dialect, DialectSpec> = {
  app: {
    id: "app",
    label: "Your own app (Resend, AWS SES, Postmark, Nodemailer, Mailgun API)",
    platforms: ["resend", "ses", "postmark", "nodemailer", "mailgun", "custom"],
    mergeField: (f, fb) => `{{${f}|${fb}}}`,
    unsubscribeUrl: "{{unsubscribe_url}}",
    notes: [
      "Use the generated render() module: it HTML-escapes every value, applies fallbacks and refuses to render without unsubscribe_url for marketing sends.",
      "Never build email HTML with raw template literals: unescaped customer data (names, order notes) becomes HTML injection in the inbox.",
      "Your app must also send List-Unsubscribe and List-Unsubscribe-Post headers. Call deliver_send_requirements for exact code.",
    ],
    verified: { source: "Truvek runtime (this package)", checked: "2026-11-28" },
  },
  handlebars: {
    id: "handlebars",
    label: "Handlebars (SendGrid dynamic templates, Mailgun templates)",
    platforms: ["sendgrid", "mailgun"],
    mergeField: (f, fb) => (fb === "" ? `{{${f}}}` : `{{#if ${f}}}{{${f}}}{{else}}${escHtml(fb)}{{/if}}`),
    unsubscribeUrl: "{{unsubscribe_url}}",
    notes: [
      "Double-brace Handlebars escapes HTML. Never switch to triple braces for customer-supplied data.",
      "SendGrid: pass unsubscribe_url in dynamic_template_data, or use its subscription tracking / ASM groups.",
    ],
    verified: { source: "Handlebars spec", checked: "2026-11-28" },
  },
  sfmc: {
    id: "sfmc",
    label: "Salesforce Marketing Cloud (AMPscript)",
    platforms: ["sfmc"],
    mergeField: (f, fb) =>
      `%%=IIF(Empty(AttributeValue("${quoteDouble(f)}")),"${quoteDouble(fb)}",AttributeValue("${quoteDouble(f)}"))=%%`,
    unsubscribeUrl: "%%unsub_center_url%%",
    notes: [
      "AttributeValue() returns empty instead of erroring when a field is missing from the sendable data extension.",
      "Use %%profile_center_url%% for a preference centre link.",
    ],
    verified: { source: "SFMC personalisation strings", checked: "2026-11-28" },
  },
  braze: {
    id: "braze",
    label: "Braze (Liquid)",
    platforms: ["braze"],
    mergeField: (f, fb) => {
      const name = f === "email" ? "email_address" : f;
      const ref = BRAZE_STANDARD.has(name) ? `\${${name}}` : `custom_attribute.\${${name}}`;
      return `{{${ref} | default: '${quoteSingle(fb)}'}}`;
    },
    unsubscribeUrl: "{{${set_user_to_unsubscribed_url}}}",
    notes: [
      "In test sends the unsubscribe tag only renders as a full URL for recipients with a profile and external ID.",
      "Braze adds RFC 8058 one-click headers for authenticated domains.",
    ],
    verified: { source: "braze.com/docs email subscriptions + custom footer", checked: "2026-11-28" },
  },
  klaviyo: {
    id: "klaviyo",
    label: "Klaviyo (Django-style tags)",
    platforms: ["klaviyo"],
    mergeField: (f, fb) =>
      KLAVIYO_STANDARD.has(f)
        ? `{{ ${f}|default:'${quoteSingle(fb)}' }}`
        : `{{ person|lookup:'${quoteSingle(f)}'|default:'${quoteSingle(fb)}' }}`,
    unsubscribeUrl: "{% unsubscribe_link %}",
    notes: [
      "{% unsubscribe %} outputs a whole <a> tag and breaks inside href. The compiler uses {% unsubscribe_link %}, which outputs only the URL.",
      "Klaviyo appends its own footer if it detects no unsubscribe tag.",
    ],
    verified: { source: "help.klaviyo.com article 115006054267", checked: "2026-11-28" },
  },
  shopify: {
    id: "shopify",
    label: "Shopify Messaging, formerly Shopify Email (Liquid)",
    platforms: ["shopify"],
    mergeField: (f, fb) => `{{ customer.${f} | default: '${quoteSingle(fb)}' }}`,
    // unsubscribe_url is the raw URL. Shopify's own example puts it in href and uses
    // {{ unsubscribe_link }} only as the visible link text, so it must not go in href.
    unsubscribeUrl: "{{ unsubscribe_url }}",
    notes: [
      "unsubscribe_url or unsubscribe_link is required in custom-coded Shopify Messaging emails. unsubscribe_url is the raw URL for href; Shopify's example uses unsubscribe_link as link text inside that anchor.",
      "If open tracking is on, the open tracking block is required. Shopify's variable table names it open_tracking but its examples use {{ open_tracking_block }}; use the name your editor accepts and send a test.",
      "Custom-coded Liquid emails are capped at 500 KB; custom Liquid sections at 50 KB.",
      "Both unsubscribe variables always point to the store's primary domain and cannot be redirected.",
    ],
    verified: { source: "help.shopify.com/en/manual/promoting-marketing/create-marketing/shopify-messaging/email/create-email/custom-liquid", checked: "2026-11-28" },
  },
};

/** Neutral merge-field pattern: {{ field | fallback }} */
export const NEUTRAL_MERGE = /\{\{\s*([a-zA-Z_][\w.]*)\s*(?:\|\s*([^}]*?))?\s*\}\}/g;
