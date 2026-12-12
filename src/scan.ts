/**
 * deliver_scan_comms_code: find the sending mistakes that leak keys or keep mailing people who left.
 *
 * The agent passes file contents in; this server never reads a disk or fetches a repo.
 * Nothing is stored or logged, and any key found is masked before it goes back in the response.
 *
 * Two kinds of check:
 *   - Secrets and browser exposure (block). Run on code and config files.
 *   - Send-code heuristics (review). Run on JS/TS and Python only. They are pattern matches over
 *     the files passed in, so a guard in another file is invisible to them; the fix text says so.
 *
 * Regex safety: inputs reach 1 MB, so every pattern runs on one line at a time with bounded
 * quantifiers. "Near" means within a window of lines, never a multiline [\s\S]* match.
 */

export type ScanSeverity = "error" | "warning";

export interface ScanFile {
  path: string;
  content: string;
}

export interface ScanFinding {
  rule: string;
  title: string;
  scope: "secrets" | "sending";
  line: number | null;
  fix: string;
  severity: ScanSeverity;
  file: string | null;
  why: string;
  found?: string;
}

export const MAX_FILES = 50;
export const MAX_FILE_CHARS = 200_000;
export const MAX_TOTAL_CHARS = 1_000_000;
const MAX_FINDINGS = 50;
const MAX_LISTED = 25;
const WINDOW = 2; // lines either side for "near" checks

const CODE_EXT = /\.(?:js|jsx|ts|tsx|mjs|cjs|mts|cts|py)$/i;
const CONFIG_EXT = /\.(?:json|ya?ml|toml|ini|env)$/i;

type Kind = "code" | "config" | "gitignore" | "skip";

const baseName = (path: string) => path.replace(/\\/g, "/").split("/").pop() ?? path;

function kindOf(path: string): Kind {
  const b = baseName(path);
  if (b === ".gitignore") return "gitignore";
  if (CODE_EXT.test(b)) return "code";
  if (CONFIG_EXT.test(b) || b.startsWith(".env")) return "config";
  return "skip";
}

/** A real local env file (.env, .env.local). Secrets belong there; example files get committed. */
function isLocalEnvFile(path: string): boolean {
  const b = baseName(path).toLowerCase();
  if (!(b.startsWith(".env") || b.endsWith(".env"))) return false;
  return !/(example|sample|template|dist|defaults)/.test(b);
}

/** Files a browser downloads: public folders, build output, or a React client component. */
function isClientFile(path: string, content: string): boolean {
  const p = "/" + path.replace(/\\/g, "/").toLowerCase();
  if (/\/(?:public|static|dist|build|out|\.next\/static)\//.test(p)) return true;
  return /^\s*["']use client["']/.test(content.slice(0, 200));
}

// ---------------------------------------------------------------------------------------------
// Secrets

interface KeyPattern {
  provider: string;
  re: RegExp;
  /** Both must appear within WINDOW lines for a match to count (for formats that are not unique). */
  near?: RegExp[];
  /** Extra check on the matched value. */
  accept?: (value: string) => boolean;
}

const mixed = (v: string) => /[a-z]/.test(v) && /[A-Z]/.test(v) && /[0-9]/.test(v);

const KEY_PATTERNS: KeyPattern[] = [
  { provider: "Resend", re: /\bre_[A-Za-z0-9_]{20,64}\b/g, accept: (v) => mixed(v.slice(3)) },
  { provider: "SendGrid", re: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g },
  { provider: "AWS", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  {
    provider: "AWS",
    re: /(?<![A-Za-z0-9/+])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/g,
    near: [/aws.{0,30}secret|secret.{0,30}aws|secretaccesskey|aws_secret_access_key/i],
    accept: mixed,
  },
  { provider: "Mailgun", re: /\bkey-[0-9a-f]{32}\b/g },
  { provider: "Mailgun", re: /\b[0-9a-f]{32}-[0-9a-f]{8}-[0-9a-f]{8}\b/g, near: [/mailgun/i] },
  { provider: "Brevo", re: /\bxkeysib-[0-9a-f]{64}-[A-Za-z0-9]{16}\b/g },
  {
    provider: "Postmark",
    re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    near: [/postmark/i, /token|key|secret/i],
  },
  { provider: "Twilio", re: /\bSK[0-9a-f]{32}\b/g },
  { provider: "Twilio", re: /\b[0-9a-f]{32}\b/g, near: [/twilio/i, /token|auth|secret/i] },
];

/** Keys published in provider docs as examples. */
const KNOWN_EXAMPLES = new Set(["AKIAIOSFODNN7EXAMPLE", "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"]);

const PLACEHOLDER_WORDS = /example|xxxx|your|placeholder|dummy|fake|sample|changeme|redacted|replace|insert/i;

export function isPlaceholder(value: string): boolean {
  if (KNOWN_EXAMPLES.has(value)) return true;
  if (PLACEHOLDER_WORDS.test(value)) return true;
  if (/(.)\1{5,}/.test(value)) return true; // re_aaaaaaaa, 000000
  if (/0123456|1234567|abcdefg/i.test(value)) return true;
  const body = value.replace(/^(?:re_|SG\.|AKIA|ASIA|key-|xkeysib-|SK)/, "");
  return new Set(body.toLowerCase()).size < 6;
}

/** Enough to recognise the key in a dashboard, never enough to use it. */
export function maskKey(value: string): string {
  const prefix = value.match(/^(?:re_|SG\.|AKIA|ASIA|key-|xkeysib-|SK)/)?.[0] ?? "";
  return `${prefix}${"•".repeat(8)}${value.slice(-4)}`;
}

function windowHas(lower: string[], i: number, tests: RegExp[]): boolean {
  const from = Math.max(0, i - WINDOW);
  const to = Math.min(lower.length - 1, i + WINDOW);
  return tests.every((t) => {
    for (let j = from; j <= to; j++) if (t.test(lower[j])) return true;
    return false;
  });
}

function scanSecrets(file: ScanFile, lines: string[], lower: string[]): ScanFinding[] {
  if (isLocalEnvFile(file.path)) return []; // the right place for keys; .gitignore is checked separately
  const client = isClientFile(file.path, file.content);
  const out: ScanFinding[] = [];
  const seen = new Set<string>();
  lines.forEach((line, i) => {
    for (const p of KEY_PATTERNS) {
      for (const m of line.matchAll(p.re)) {
        const value = m[0];
        if (seen.has(value) || isPlaceholder(value)) continue;
        if (p.accept && !p.accept(value)) continue;
        if (p.near && !windowHas(lower, i, p.near)) continue;
        seen.add(value);
        out.push(
          client
            ? {
                rule: "esp_key_client_exposed",
                title: `${p.provider} key in a file sent to browsers`,
                scope: "secrets",
                line: i + 1,
                severity: "error",
                file: file.path,
                found: maskKey(value),
                why: "Anyone who loads the page can read this key and send mail or SMS as you, which burns your sending reputation and your bill.",
                fix: `Rotate this ${p.provider} key now: it is already public. Move sending to a server route that reads the new key from an environment variable.`,
              }
            : {
                rule: "esp_key_hardcoded",
                title: `${p.provider} key written into the code`,
                scope: "secrets",
                line: i + 1,
                severity: "error",
                file: file.path,
                found: maskKey(value),
                why: "Keys in source end up in git history and anywhere the code is copied. Deleting the line later does not remove it from history.",
                fix: `Rotate this ${p.provider} key, then read the new one from an environment variable set on the server, not in the code.`,
              },
        );
      }
    }
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Browser-exposed env vars

const PUBLIC_PREFIX = /\b(NEXT_PUBLIC_|NUXT_PUBLIC_|EXPO_PUBLIC_|REACT_APP_|VITE_|PUBLIC_)([A-Z0-9_]{1,60})\b/g;
const PROVIDERS = new Set(["RESEND", "SENDGRID", "POSTMARK", "MAILGUN", "BREVO", "SENDINBLUE", "TWILIO", "SES", "AWS", "SMTP", "MAILCHIMP", "MANDRILL"]);
const SECRET_WORDS = new Set(["KEY", "TOKEN", "SECRET", "PASS", "PASSWORD", "APIKEY"]);

function scanPublicEnv(file: ScanFile, lines: string[]): ScanFinding[] {
  const out: ScanFinding[] = [];
  const seen = new Set<string>();
  lines.forEach((line, i) => {
    for (const m of line.matchAll(PUBLIC_PREFIX)) {
      const name = m[1] + m[2];
      // PUBLIC_ also matches inside NEXT_PUBLIC_; the longer prefix is reported once.
      if (m[1] === "PUBLIC_" && /(?:NEXT|NUXT|EXPO)_$/.test(line.slice(0, m.index))) continue;
      const parts = m[2].split("_");
      if (!parts.some((t) => PROVIDERS.has(t)) || !parts.some((t) => SECRET_WORDS.has(t))) continue;
      if (seen.has(name)) continue;
      seen.add(name);
      out.push({
        rule: "esp_key_public_env",
        title: `${name} is bundled into browser code`,
        scope: "secrets",
        line: i + 1,
        severity: "error",
        file: file.path,
        found: name,
        why: `The ${m[1]} prefix tells the build to copy this value into JavaScript every visitor downloads, so the key is public.`,
        fix: `Rename it without the ${m[1]} prefix, read it only in server code, and rotate the key if this has been deployed.`,
      });
    }
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// .gitignore

const ENV_COVERED = new Set([".env", "/.env", ".env*", "/.env*", "*.env", "**/.env", "**/.env*"]);

export function gitignoreCoversEnv(content: string): boolean {
  let covered = false;
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("!") && /\.env$/.test(line)) covered = false; // !.env re-includes it
    else if (ENV_COVERED.has(line)) covered = true;
  }
  return covered;
}

// ---------------------------------------------------------------------------------------------
// Send-code heuristics (JS/TS and Python)

const SEND_CALLS: { provider: string; re: RegExp }[] = [
  { provider: "Resend", re: /\bresend\.(?:emails|batch)\.send\b|\bresend\.Emails\.send\b/i },
  { provider: "SendGrid", re: /\bsgMail\.send(?:Multiple)?\(|\bsg\.send\(/ },
  { provider: "SES", re: /\bSend(?:Raw)?EmailCommand\b|\b(?:ses|sesv2|ses_client|client)\.send_(?:raw_)?email\(/ },
  { provider: "Postmark", re: /\b\w{0,30}[cC]lient\.sendEmail(?:WithTemplate|Batch)?\(|\bpostmark\.emails\.send\(/ },
  { provider: "Nodemailer", re: /\.sendMail\(/ },
  { provider: "Mailgun", re: /\b(?:mg|mailgun)\.messages\.create\(|api\.(?:eu\.)?mailgun\.net\/v3\/[^"'\s]{1,100}\/messages/ },
];

const SUPPRESSION = /suppress|unsubscri|opt_?out|optedout|opted_out|bounced|do_?not_?(?:email|contact|mail)|blocklist|denylist|is_?subscribed|consent/i;
const IDEMPOTENCY = /idempoten|dedup|already_?sent|sent_?at\b/i;
const WEBHOOK = /email\.bounced|email\.complained|spamcomplaint|spamreport|\bbounce_?type|notificationtype|permanent_fail|svix|\/webhooks?\/[\w/-]{0,40}(?:bounce|complain|resend|sendgrid|postmark|ses|mailgun)|["']bounce["']|["']complaint["']|on_?bounce|handle_?bounce/i;

const isComment = (line: string) => /^\s*(?:\/\/|#|\*|\/\*)/.test(line);

interface SendSite {
  file: string;
  line: number;
  provider: string;
}

function findSends(file: ScanFile, lines: string[]): SendSite[] {
  const out: SendSite[] = [];
  lines.forEach((line, i) => {
    if (isComment(line)) return;
    for (const s of SEND_CALLS) if (s.re.test(line)) out.push({ file: file.path, line: i + 1, provider: s.provider });
  });
  return out;
}

function fileHas(lines: string[], re: RegExp, skip?: RegExp): boolean {
  return lines.some((l) => !isComment(l) && re.test(l) && !(skip && skip.test(l)));
}

const ELSEWHERE = "If the check already happens in a caller or middleware file that was not passed in, pass that file too and this finding goes away.";

// ---------------------------------------------------------------------------------------------

export interface ScanResult {
  verdict: "pass" | "review" | "block";
  findings: ScanFinding[];
  findings_truncated?: number;
  files_scanned: number;
  files_skipped: { path: string; reason: string }[];
  sends_found: SendSite[];
  note: string;
}

export function validateFiles(files: ScanFile[]): string | null {
  if (files.length > MAX_FILES) return `Too many files: ${files.length}. Pass at most ${MAX_FILES} per call and split the rest across calls.`;
  const big = files.find((f) => f.content.length > MAX_FILE_CHARS);
  if (big) return `${big.path} is ${big.content.length} characters; the limit is ${MAX_FILE_CHARS} per file. Pass the sending code, not built bundles or lockfiles.`;
  const total = files.reduce((n, f) => n + f.content.length, 0);
  if (total > MAX_TOTAL_CHARS) return `Files total ${total} characters; the limit is ${MAX_TOTAL_CHARS} per call. Split them across calls.`;
  if (!files.some((f) => kindOf(f.path) !== "skip")) {
    return "None of these files can be scanned. Pass JS/TS (.js, .ts, .jsx, .tsx, .mjs, .cjs) or Python (.py) source, config (.json, .yml, .yaml, .toml, .ini, .env*) or .gitignore.";
  }
  return null;
}

export function scanCode(files: ScanFile[]): ScanResult {
  const findings: ScanFinding[] = [];
  const skipped: { path: string; reason: string }[] = [];
  const sends: SendSite[] = [];
  const perFileSends = new Map<string, { lines: string[]; sites: SendSite[] }>();
  let webhookSeen = false;
  let scanned = 0;
  let gitignore: ScanFile | undefined;
  let envFilePassed = false;

  for (const file of files) {
    const kind = kindOf(file.path);
    if (kind === "skip") {
      skipped.push({ path: file.path, reason: "unsupported file type" });
      continue;
    }
    scanned++;
    if (kind === "gitignore") {
      // The root .gitignore is the one with the shortest path.
      if (!gitignore || file.path.length < gitignore.path.length) gitignore = file;
      continue;
    }
    if (isLocalEnvFile(file.path)) envFilePassed = true;
    const lines = file.content.split(/\r?\n/);
    const lower = lines.map((l) => l.toLowerCase());
    findings.push(...scanSecrets(file, lines, lower), ...scanPublicEnv(file, lines));
    if (kind !== "code") continue;
    if (!webhookSeen && fileHas(lines, WEBHOOK)) webhookSeen = true;
    const sites = findSends(file, lines);
    if (sites.length) {
      sends.push(...sites);
      perFileSends.set(file.path, { lines, sites });
    }
  }

  if (gitignore && !gitignoreCoversEnv(gitignore.content)) {
    findings.push({
      rule: "env_not_gitignored",
      title: ".env files are not in .gitignore",
      scope: "secrets",
      line: null,
      severity: "error",
      file: gitignore.path,
      why: envFilePassed
        ? "A .env file was passed in and nothing stops git committing it, keys and all."
        : "The first git add . will commit any .env file in the project, keys and all.",
      fix: "Add .env* to .gitignore. If a .env file was ever committed, rotate every key in it: removing it later leaves it in git history.",
    });
  }

  for (const [path, { lines, sites }] of perFileSends) {
    const first = sites[0];
    const providers = [...new Set(sites.map((s) => s.provider))].join(", ");
    if (!fileHas(lines, SUPPRESSION, /list-unsubscribe/i)) {
      findings.push({
        rule: "send_without_suppression_check",
        title: "Sends without checking who has unsubscribed or bounced",
        scope: "sending",
        line: first.line,
        severity: "warning",
        file: path,
        why: `This file sends through ${providers} and never looks up a suppression list. Mailing unsubscribed addresses breaks spam law; mailing bounced or complaining ones gets the domain blocked.`,
        fix: `Before each send, look the recipient up in a suppression list fed by unsubscribes, hard bounces and complaints, and skip suppressed addresses. ${ELSEWHERE}`,
      });
    }
    if (!fileHas(lines, IDEMPOTENCY)) {
      findings.push({
        rule: "send_without_idempotency",
        title: "Nothing stops the same email going twice",
        scope: "sending",
        line: first.line,
        severity: "warning",
        file: path,
        why: "Retries, double clicks and replayed jobs send duplicates when a send has no unique key. Duplicate sends drive complaints.",
        fix: `Give each send a unique key, record it before sending and skip the send if it is already recorded. Resend also accepts it as the Idempotency-Key header. ${ELSEWHERE}`,
      });
    }
  }

  if (sends.length && !webhookSeen) {
    findings.push({
      rule: "no_bounce_webhook",
      title: "No bounce or complaint webhook found",
      scope: "sending",
      line: null,
      severity: "warning",
      file: null,
      why: "Without a webhook the app never learns which addresses bounced or marked mail as spam, keeps mailing them and loses its sending reputation.",
      fix: `Add a route that receives your provider's bounce and complaint events, verifies their signature and adds those addresses to the suppression list. ${ELSEWHERE}`,
    });
  }

  const verdict = findings.some((f) => f.severity === "error") ? "block" : findings.length ? "review" : "pass";
  return {
    verdict,
    findings: findings.slice(0, MAX_FINDINGS),
    ...(findings.length > MAX_FINDINGS ? { findings_truncated: findings.length - MAX_FINDINGS } : {}),
    files_scanned: scanned,
    files_skipped: skipped.slice(0, MAX_LISTED),
    sends_found: sends.slice(0, MAX_LISTED),
    note: "Keys are masked. Send-code checks are pattern matches over the files passed in only. Nothing is stored.",
  };
}
