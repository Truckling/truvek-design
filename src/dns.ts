/**
 * deliver_check_dns: is a sending domain set up so Gmail, Yahoo and Outlook will accept its mail?
 *
 * Reads public DNS only (SPF, DMARC, DKIM and MX records). It never connects to the domain's
 * servers and never sends mail.
 *
 * Security: lookups go to public resolvers, not the host's own. On Railway the host resolver
 * also answers *.railway.internal, and a tool that reports what it finds there would let anyone
 * map Truvek's private network. Internal-only names are refused before any lookup.
 */
import { Resolver } from "node:dns/promises";

export type DnsSeverity = "error" | "warning";

export interface DnsFinding {
  rule: string;
  title: string;
  scope: "dns";
  line: null;
  fix: string;
  severity: DnsSeverity;
  record: string;
  why: string;
  found?: string;
}

/** The two lookups we need. Tests pass a fake; production uses public resolvers. */
export interface DnsLookup {
  txt(name: string): Promise<string[]>;
  mx(name: string): Promise<string[]>;
}

const PUBLIC_RESOLVERS = ["1.1.1.1", "8.8.8.8"];

/** Missing records are an answer (empty). Anything else, such as a timeout, is thrown. */
const MISSING = new Set(["ENOTFOUND", "ENODATA", "NXDOMAIN"]);

export function publicDns(): DnsLookup {
  const r = new Resolver({ timeout: 3000, tries: 2 });
  r.setServers(PUBLIC_RESOLVERS);
  const safe = async <T>(fn: () => Promise<T[]>): Promise<T[]> => {
    try {
      return await fn();
    } catch (e) {
      if (MISSING.has((e as NodeJS.ErrnoException).code ?? "")) return [];
      throw e;
    }
  };
  return {
    txt: async (name) => (await safe(() => r.resolveTxt(name))).map((chunks) => chunks.join("")),
    mx: async (name) => (await safe(() => r.resolveMx(name))).map((m) => m.exchange),
  };
}

// Selectors the common providers use. SES and Postmark generate per-account selectors,
// so those senders should pass their own.
export const COMMON_DKIM_SELECTORS = [
  "resend", "google", "selector1", "selector2", "k1", "k2", "s1", "s2", "smtpapi",
  "mandrill", "mxvault", "default", "dkim", "mail", "pm", "mailjet", "zoho",
];

// Second-level suffixes where the registrable domain has three labels (example.com.au).
const TWO_PART_SUFFIXES = new Set([
  "com.au", "net.au", "org.au", "edu.au", "gov.au", "asn.au", "id.au",
  "co.uk", "org.uk", "me.uk", "ac.uk", "gov.uk", "co.nz", "org.nz", "net.nz",
  "com.br", "co.jp", "co.za", "com.sg", "com.my", "co.in", "com.mx", "co.kr",
]);

const SPF_LOOKUP_LIMIT = 10;
const MAX_QUERIES = 30;

export function normaliseDomain(input: string): string | { error: string } {
  let d = input.trim().toLowerCase();
  d = d.replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/^.*@/, "").replace(/\.$/, "");
  if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(d)) {
    return { error: `"${input}" is not a domain name. Pass the domain you send from, such as mail.example.com.` };
  }
  if (/\.(internal|local|localhost|lan|home|corp|test|invalid|example)$/.test(d) || d.endsWith(".arpa")) {
    return { error: `"${d}" is not a public domain. Pass the public domain you send from.` };
  }
  return d;
}

export function isRootDomain(domain: string): boolean {
  const labels = domain.split(".");
  if (labels.length === 2) return true;
  return labels.length === 3 && TWO_PART_SUFFIXES.has(labels.slice(1).join("."));
}

/** Standard fields first (rule, title, scope, line, fix), then the detail. */
const finding = ({ rule, title, fix, ...detail }: Omit<DnsFinding, "scope" | "line">): DnsFinding => ({ rule, title, scope: "dns", line: null, fix, ...detail });

const tag = (record: string, name: string) =>
  record.split(";").map((p) => p.trim()).find((p) => p.toLowerCase().startsWith(name + "="))?.slice(name.length + 1).trim();

interface SpfWalk { lookups: number; queries: number; broken: string[] }

/** Count the DNS lookups an SPF check costs receivers (RFC 7208 section 4.6.4 caps it at 10). */
async function walkSpf(record: string, dns: DnsLookup, walk: SpfWalk, seen: Set<string>): Promise<void> {
  for (const term of record.split(/\s+/).slice(1)) {
    const t = term.replace(/^[+\-~?]/, "").toLowerCase();
    const target = t.startsWith("include:") ? t.slice(8) : t.startsWith("redirect=") ? t.slice(9) : null;
    if (/^(a|mx|ptr|exists)([:/]|$)/.test(t)) walk.lookups++;
    if (!target) continue;
    walk.lookups++;
    if (seen.has(target) || walk.queries >= MAX_QUERIES) continue;
    seen.add(target);
    walk.queries++;
    const child = (await dns.txt(target)).filter((r) => /^v=spf1(\s|$)/i.test(r));
    if (child.length !== 1) walk.broken.push(target);
    else await walkSpf(child[0], dns, walk, seen);
  }
}

export async function checkDns(domain: string, opts: { kind: "marketing" | "transactional"; dkim_selectors: string[] }, dns: DnsLookup = publicDns()) {
  const findings: DnsFinding[] = [];

  // SPF: which servers may send for this domain
  const spfRecords = (await dns.txt(domain)).filter((r) => /^v=spf1(\s|$)/i.test(r));
  let spf: Record<string, unknown> = { found: false };
  if (spfRecords.length === 0) {
    findings.push(finding({
      rule: "spf-missing", title: "No SPF record", severity: "error", record: domain,
      why: "Without SPF, receivers can't tell which servers may send for this domain. Gmail and Yahoo require SPF or DKIM on all mail, and both for bulk senders.",
      fix: `Add a TXT record on ${domain} starting v=spf1, with the include your email provider gives you, ending in ~all or -all.`,
    }));
  } else if (spfRecords.length > 1) {
    findings.push(finding({
      rule: "spf-multiple", title: "More than one SPF record", severity: "error", record: domain, found: spfRecords.join(" | "),
      why: "Two SPF records make SPF fail outright (RFC 7208 permerror), so every message fails the check.",
      fix: "Merge them into one TXT record: one v=spf1, every include, one all at the end.",
    }));
    spf = { found: true, records: spfRecords };
  } else {
    const record = spfRecords[0];
    const walk: SpfWalk = { lookups: 0, queries: 0, broken: [] };
    await walkSpf(record, dns, walk, new Set([domain]));
    const all = record.toLowerCase().split(/\s+/).find((t) => /^[+\-~?]?all$/.test(t));
    const hasRedirect = /\sredirect=/i.test(record);
    spf = { found: true, record, dns_lookups: walk.lookups, all: all ?? null };
    if (walk.lookups > SPF_LOOKUP_LIMIT) {
      findings.push(finding({
        rule: "spf-too-many-lookups", title: "SPF needs too many lookups", severity: "error", record: domain, found: `${walk.lookups} lookups`,
        why: `Receivers stop after ${SPF_LOOKUP_LIMIT} DNS lookups and fail SPF (RFC 7208 permerror). Each include, a, mx, ptr, exists and redirect counts, including the ones inside each include.`,
        fix: "Remove includes for providers you no longer send through, or move one kind of mail (such as marketing) to its own subdomain with its own SPF record.",
      }));
    }
    for (const target of walk.broken) {
      findings.push(finding({
        rule: "spf-include-broken", title: "SPF include points at nothing", severity: "error", record: domain, found: target,
        why: `${target} has no single SPF record, so receivers treat the whole SPF check as an error.`,
        fix: `Check the spelling of include:${target} against your provider's setup page, or remove it.`,
      }));
    }
    if (all === "all" || all === "+all") {
      findings.push(finding({
        rule: "spf-pass-all", title: "SPF lets anyone send as this domain", severity: "error", record: domain, found: all,
        why: "+all tells receivers every server on the internet may send for this domain, which makes spoofing trivial.",
        fix: "End the record with ~all (or -all once DMARC reports show nothing legitimate failing).",
      }));
    } else if (all === "?all") {
      findings.push(finding({
        rule: "spf-neutral-all", title: "SPF ends neutral", severity: "warning", record: domain, found: all,
        why: "?all tells receivers to ignore SPF for unlisted servers, so it gives no protection.",
        fix: "End the record with ~all, or -all once DMARC reports show nothing legitimate failing.",
      }));
    } else if (!all && !hasRedirect) {
      findings.push(finding({
        rule: "spf-no-all", title: "SPF has no ending rule", severity: "warning", record: domain,
        why: "Without an all mechanism, mail from unlisted servers gets a neutral result instead of failing.",
        fix: "Add ~all to the end of the record.",
      }));
    }
  }

  // DMARC: what receivers do when SPF and DKIM fail, and where to send reports
  const dmarcRecords = (await dns.txt(`_dmarc.${domain}`)).filter((r) => /^v=DMARC1/i.test(r));
  let dmarc: Record<string, unknown> = { found: false };
  if (dmarcRecords.length === 0) {
    findings.push(finding({
      rule: "dmarc-missing", title: "No DMARC record", severity: "error", record: `_dmarc.${domain}`,
      why: "Gmail and Yahoo require DMARC from anyone sending 5,000 or more messages a day to them, and mail without it is more likely to land in spam at any volume. A DMARC record on the parent domain also covers subdomains.",
      fix: `Add a TXT record on _dmarc.${domain}: v=DMARC1; p=none; rua=mailto:dmarc@${domain}. Move to p=quarantine once the reports look clean.`,
    }));
  } else if (dmarcRecords.length > 1) {
    findings.push(finding({
      rule: "dmarc-multiple", title: "More than one DMARC record", severity: "error", record: `_dmarc.${domain}`, found: dmarcRecords.join(" | "),
      why: "Receivers ignore DMARC entirely when there is more than one record.",
      fix: "Keep one v=DMARC1 record and delete the rest.",
    }));
  } else {
    const record = dmarcRecords[0];
    const policy = tag(record, "p")?.toLowerCase();
    dmarc = { found: true, record, policy: policy ?? null, reports_to: tag(record, "rua") ?? null };
    if (!policy || !["none", "quarantine", "reject"].includes(policy)) {
      findings.push(finding({
        rule: "dmarc-invalid", title: "DMARC record has no valid policy", severity: "error", record: `_dmarc.${domain}`, found: record,
        why: "A DMARC record needs p=none, p=quarantine or p=reject. Without one, receivers ignore it.",
        fix: "Add p=none to start, then raise it to quarantine once reports look clean.",
      }));
    } else if (policy === "none") {
      findings.push(finding({
        rule: "dmarc-policy-none", title: "DMARC only monitors", severity: "warning", record: `_dmarc.${domain}`, found: "p=none",
        why: "p=none meets Gmail and Yahoo's minimum, but receivers still deliver mail that fails, so anyone can spoof the domain.",
        fix: "Once DMARC reports show your own mail passing, change p=none to p=quarantine, then p=reject.",
      }));
    }
  }

  // DKIM: signatures. Selectors aren't discoverable, so try the caller's and the common ones.
  const selectors = [...new Set([...opts.dkim_selectors.map((s) => s.trim().toLowerCase()).filter(Boolean), ...COMMON_DKIM_SELECTORS])];
  const dkimFound: string[] = [];
  const dkimRevoked: string[] = [];
  await Promise.all(selectors.map(async (s) => {
    const recs = await dns.txt(`${s}._domainkey.${domain}`);
    const key = recs.find((r) => /(^|;)\s*p=/i.test(r) || /v=DKIM1/i.test(r));
    if (!key) return;
    if (tag(key, "p") === "") dkimRevoked.push(s);
    else dkimFound.push(s);
  }));
  const missingAsked = opts.dkim_selectors.filter((s) => !dkimFound.includes(s.trim().toLowerCase()));
  if (opts.dkim_selectors.length && missingAsked.length) {
    findings.push(finding({
      rule: "dkim-selector-missing", title: "DKIM key not found", severity: "error", record: `${missingAsked[0]}._domainkey.${domain}`, found: missingAsked.join(", "),
      why: "Your provider signs mail with this selector, but there is no key in DNS to check the signature against, so DKIM fails.",
      fix: "Copy the DKIM record from your provider's domain setup page exactly, as a TXT or CNAME record on that name.",
    }));
  } else if (!dkimFound.length) {
    findings.push(finding({
      rule: "dkim-not-found", title: "No DKIM key at the usual names", severity: "warning", record: `<selector>._domainkey.${domain}`,
      why: "DKIM signs each message so receivers can trust it. Gmail and Yahoo require it for bulk senders. Selectors can't be listed from DNS, so a key under an unusual name won't show here.",
      fix: "Add the DKIM record from your provider's domain setup page, or call again with dkim_selectors set to the selector it gave you (SES and Postmark use per-account selectors).",
    }));
  }
  for (const s of dkimRevoked) {
    findings.push(finding({
      rule: "dkim-key-revoked", title: "DKIM key is empty", severity: "warning", record: `${s}._domainkey.${domain}`,
      why: "An empty p= value means the key was revoked, so any mail still signed with it fails DKIM.",
      fix: "Remove the record if nothing signs with it, or replace it with the current key from your provider.",
    }));
  }

  // MX: where bounces and replies go
  const mx = await dns.mx(domain);
  if (!mx.length) {
    findings.push(finding({
      rule: "mx-missing", title: "Domain can't receive mail", severity: "warning", record: domain,
      why: "With no MX record, replies and some bounce notices have nowhere to go, and some receivers distrust senders that can't receive.",
      fix: "Add the MX records your provider gives you for bounces, or point MX at the mailbox that handles replies.",
    }));
  }

  if (opts.kind === "marketing" && isRootDomain(domain)) {
    findings.push(finding({
      rule: "marketing-on-root-domain", title: "Marketing sent from the main domain", severity: "warning", record: domain,
      why: "Spam complaints on marketing mail hurt the reputation of the domain it comes from. On the main domain that also slows down receipts, password resets and staff email.",
      fix: `Send marketing from a subdomain such as news.${domain}, with its own SPF and DKIM, and keep transactional mail on another.`,
    }));
  }

  const order = { error: 0, warning: 1 } as const;
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  const verdict = findings.some((f) => f.severity === "error") ? "block" : findings.length ? "review" : "pass";
  return {
    verdict: verdict as "pass" | "review" | "block",
    findings,
    domain,
    spf,
    dmarc,
    dkim: { found_selectors: dkimFound.sort(), checked: selectors.length },
    mx,
  };
}
