import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { gitignoreCoversEnv, isPlaceholder, maskKey, scanCode, validateFiles, type ScanFile } from "../src/scan.js";
import { createServer } from "../src/server.js";

// Fake keys are generated here, never written out, so GitHub push protection and secret
// scanners don't mistake this file for one holding real keys. Seeded, so runs are repeatable.
function gen(alphabet: string, n: number, seed: number): string {
  // mulberry32: 32-bit integer maths, so no float precision loss.
  let a = seed >>> 0;
  let s = "";
  for (let i = 0; i < n; i++) {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    s += alphabet[((t ^ (t >>> 14)) >>> 0) % alphabet.length];
  }
  return s;
}
const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const HEX = "0123456789abcdef";
const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

const KEYS = {
  resend: "re_" + gen(ALNUM, 9, 1) + "_" + gen(ALNUM, 24, 2),
  sendgrid: "SG." + gen(ALNUM + "-_", 22, 3) + "." + gen(ALNUM + "-_", 43, 4),
  aws: "AK" + "IA" + gen(UPPER, 16, 5),
  awsSecret: gen(ALNUM + "/+", 40, 6),
  mailgun: "key-" + gen(HEX, 32, 7),
  brevo: "xkey" + "sib-" + gen(HEX, 64, 8) + "-" + gen(ALNUM, 16, 9),
  postmark: [gen(HEX, 8, 10), gen(HEX, 4, 11), gen(HEX, 4, 12), gen(HEX, 4, 13), gen(HEX, 12, 14)].join("-"),
  twilioSk: "SK" + gen(HEX, 32, 15),
  twilioToken: gen(HEX, 32, 16),
};

const rules = (r: { findings: { rule: string }[] }) => r.findings.map((f) => f.rule).sort();
const f = (path: string, content: string): ScanFile => ({ path, content });

describe("deliver_scan_comms_code: keys", () => {
  const cases: [string, string, string][] = [
    ["Resend", "src/email.ts", `const resend = new Resend("${KEYS.resend}");`],
    ["SendGrid", "src/email.js", `sgMail.setApiKey('${KEYS.sendgrid}');`],
    ["AWS", "app/ses.py", `client = boto3.client("ses", aws_access_key_id="${KEYS.aws}")`],
    ["AWS", "app/ses.py", `aws_secret_access_key = "${KEYS.awsSecret}"`],
    ["Mailgun", "config/mail.yml", `mailgun_api_key: ${KEYS.mailgun}`],
    ["Brevo", "config.json", `{ "brevoKey": "${KEYS.brevo}" }`],
    ["Postmark", "settings.toml", `postmark_server_token = "${KEYS.postmark}"`],
    ["Twilio", "sms.py", `client = Client(sid, "${KEYS.twilioSk}")`],
    ["Twilio", "sms.py", `TWILIO_AUTH_TOKEN = "${KEYS.twilioToken}"`],
  ];

  for (const [provider, path, line] of cases) {
    it(`blocks a hardcoded ${provider} key in ${path}`, () => {
      const r = scanCode([f(path, `// setup\n${line}\n`)]);
      expect(r.verdict).toBe("block");
      expect(r.findings[0]).toMatchObject({ rule: "esp_key_hardcoded", line: 2, file: path, scope: "secrets" });
      expect(r.findings[0].title).toContain(provider);
    });
  }

  it("never returns the key itself, only a mask", () => {
    const all = Object.entries(KEYS).map(([k, v]) => `${k.includes("twilio") ? "twilio token" : k.includes("postmark") ? "postmark token" : k === "awsSecret" ? "aws_secret_access_key" : k} = "${v}"`);
    const r = scanCode([f("src/keys.ts", all.join("\n"))]);
    expect(r.findings.length).toBe(Object.keys(KEYS).length);
    const out = JSON.stringify(r);
    for (const v of Object.values(KEYS)) expect(out).not.toContain(v.slice(4, -4));
    expect(maskKey(KEYS.resend)).toBe("re_••••••••" + KEYS.resend.slice(-4));
  });

  it("skips placeholders and the AWS documentation key", () => {
    const code = [
      'const resend = new Resend("re_your_api_key_goes_here_123");',
      'aws_access_key_id = "AKIAIOSFODNN7EXAMPLE"',
      'aws_secret_access_key = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"',
      "SENDGRID_API_KEY=SG.xxxxxxxxxxxxxxxxxxxxxx.xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
      `mailgun = "key-${"0".repeat(32)}"`,
    ].join("\n");
    expect(scanCode([f("src/a.ts", code)]).verdict).toBe("pass");
    expect(isPlaceholder("re_aaaaaaaaaaaaaaaaaaaaaaaa")).toBe(true);
  });

  it("ignores Postmark-shaped and Twilio-shaped values with no provider nearby", () => {
    const r = scanCode([f("src/ids.ts", `const id = "${KEYS.postmark}";\nconst hash = "${KEYS.twilioToken}";`)]);
    expect(r.verdict).toBe("pass");
  });

  it("does not flag keys in a local .env file, but does in .env.example", () => {
    expect(scanCode([f(".env", `RESEND_API_KEY=${KEYS.resend}`)]).verdict).toBe("pass");
    expect(scanCode([f(".env.local", `RESEND_API_KEY=${KEYS.resend}`)]).verdict).toBe("pass");
    expect(rules(scanCode([f(".env.example", `RESEND_API_KEY=${KEYS.resend}`)]))).toEqual(["esp_key_hardcoded"]);
  });

  it("calls out keys in files sent to browsers", () => {
    expect(rules(scanCode([f("public/app.js", `fetch(u,{headers:{Authorization:"Bearer ${KEYS.resend}"}})`)]))).toEqual(["esp_key_client_exposed"]);
    expect(rules(scanCode([f("app/form.tsx", `"use client";\nconst k = "${KEYS.resend}";`)]))).toEqual(["esp_key_client_exposed"]);
  });
});

describe("deliver_scan_comms_code: browser env prefixes", () => {
  for (const prefix of ["NEXT_PUBLIC_", "VITE_", "REACT_APP_", "EXPO_PUBLIC_", "NUXT_PUBLIC_", "PUBLIC_"]) {
    it(`blocks ${prefix}RESEND_API_KEY`, () => {
      const r = scanCode([f(".env", `${prefix}RESEND_API_KEY=abc`)]);
      expect(r.findings).toHaveLength(1);
      expect(r.findings[0]).toMatchObject({ rule: "esp_key_public_env", found: `${prefix}RESEND_API_KEY` });
    });
  }

  it("reads the prefix from code as well as env files", () => {
    expect(rules(scanCode([f("src/send.ts", "const key = process.env.NEXT_PUBLIC_SENDGRID_KEY;")]))).toEqual(["esp_key_public_env"]);
    expect(rules(scanCode([f("src/send.ts", "const key = import.meta.env.VITE_TWILIO_AUTH_TOKEN;")]))).toEqual(["esp_key_public_env"]);
  });

  it("leaves public values that are not provider secrets alone", () => {
    expect(scanCode([f(".env", "NEXT_PUBLIC_SITE_URL=https://x.io\nNEXT_PUBLIC_RESEND_AUDIENCE=abc\nVITE_API_KEY=abc")]).verdict).toBe("pass");
  });
});

describe("deliver_scan_comms_code: .gitignore", () => {
  for (const line of [".env", "/.env", ".env*", "/.env*", "*.env", "**/.env"]) {
    it(`treats "${line}" as covering .env`, () => expect(gitignoreCoversEnv(`node_modules\n${line}\n!.env.example\n`)).toBe(true));
  }

  it("blocks when .env is not covered", () => {
    expect(gitignoreCoversEnv("node_modules\n.env.local\n# .env\n")).toBe(false);
    expect(gitignoreCoversEnv(".env\n!.env\n")).toBe(false);
    const r = scanCode([f(".gitignore", "node_modules\ndist\n"), f("src/a.ts", "export {}")]);
    expect(rules(r)).toEqual(["env_not_gitignored"]);
    expect(r.verdict).toBe("block");
  });
});

describe("deliver_scan_comms_code: send code", () => {
  const send = `import { Resend } from "resend";\nconst resend = new Resend(process.env.RESEND_API_KEY);\nexport async function send(to: string) {\n  await resend.emails.send({ from, to, subject, html });\n}\n`;

  it("flags a bare send for review, with the file and line", () => {
    const r = scanCode([f("src/email.ts", send)]);
    expect(r.verdict).toBe("review");
    expect(rules(r)).toEqual(["no_bounce_webhook", "send_without_idempotency", "send_without_suppression_check"]);
    expect(r.findings.find((x) => x.rule === "send_without_suppression_check")).toMatchObject({ file: "src/email.ts", line: 4, severity: "warning" });
    expect(r.sends_found).toEqual([{ file: "src/email.ts", line: 4, provider: "Resend" }]);
  });

  it("says a guard may live in a file that was not passed in", () => {
    const r = scanCode([f("src/email.ts", send)]);
    for (const x of r.findings) expect(x.fix).toContain("caller or middleware file that was not passed in");
  });

  it("passes when suppression, idempotency and a webhook are all there", () => {
    const guarded = send.replace("export async", "// skip suppressed\nexport async").replace("{ from, to", "{ from, to").replace("await resend", "if (await isSuppressed(to)) return;\n  await resend").replace("html })", "html }, { idempotencyKey: key })");
    const hook = `export async function POST(req) {\n  const evt = verify(req);\n  if (evt.type === "email.bounced") await suppress(evt.data.to);\n}\n`;
    const r = scanCode([f("src/email.ts", guarded), f("app/api/webhooks/resend/route.ts", hook)]);
    expect(r.findings).toEqual([]);
    expect(r.verdict).toBe("pass");
  });

  it("does not count a List-Unsubscribe header as a suppression check", () => {
    const r = scanCode([f("src/email.ts", send.replace("html }", `html, headers: { "List-Unsubscribe": url } }`))]);
    expect(rules(r)).toContain("send_without_suppression_check");
  });

  it("finds sends for each provider in JS and Python", () => {
    const lines = [
      ["a.js", "await sgMail.send(msg);", "SendGrid"],
      ["b.ts", "await ses.send(new SendEmailCommand(params));", "SES"],
      ["c.ts", "await client.sendEmail({ From });", "Postmark"],
      ["d.js", "await transporter.sendMail(opts);", "Nodemailer"],
      ["e.js", "await mg.messages.create(domain, data);", "Mailgun"],
      ["f.py", "resend.Emails.send(params)", "Resend"],
      ["g.py", "ses.send_email(Source=src, Destination=d, Message=m)", "SES"],
      ["h.py", 'requests.post("https://api.mailgun.net/v3/mg.example.com/messages", auth=a)', "Mailgun"],
    ];
    const r = scanCode(lines.map(([p, c]) => f(p, c)));
    expect(r.sends_found.map((s) => s.provider)).toEqual(lines.map((l) => l[2]));
  });

  it("runs send heuristics on code only, not config", () => {
    expect(scanCode([f("notes.yml", "example: resend.emails.send(x)")]).verdict).toBe("pass");
  });

  it("ignores sends in comments", () => {
    expect(scanCode([f("a.ts", "// await resend.emails.send(x)")]).verdict).toBe("pass");
  });
});

describe("deliver_scan_comms_code: limits and safety", () => {
  it("rejects too many files, oversized files and unsupported types with a clear message", () => {
    expect(validateFiles(Array.from({ length: 51 }, (_, i) => f(`${i}.ts`, "")))).toMatch(/at most 50/);
    expect(validateFiles([f("a.ts", "x".repeat(200_001))])).toMatch(/limit is 200000 per file/);
    expect(validateFiles(Array.from({ length: 6 }, (_, i) => f(`${i}.ts`, "x".repeat(199_000))))).toMatch(/limit is 1000000 per call/);
    expect(validateFiles([f("logo.png", "x"), f("README.md", "x")])).toMatch(/None of these files can be scanned/);
    expect(validateFiles([f("logo.png", "x"), f("a.ts", "x")])).toBeNull();
  });

  it("lists skipped files", () => {
    expect(scanCode([f("logo.png", "x"), f("a.ts", "x")]).files_skipped).toEqual([{ path: "logo.png", reason: "unsupported file type" }]);
  });

  it("scans a 1 MB worst case quickly (no catastrophic backtracking)", () => {
    const nasty = [
      "re_" + "a_".repeat(99_000),
      "SG." + "A".repeat(99_000),
      "aws secret " + "A/".repeat(49_000),
      "twilio token " + "0".repeat(99_000),
      ("NEXT_PUBLIC_" + "A_".repeat(30) + " ").repeat(1_500),
      "x".repeat(99_000) + "-",
      "// " + "resend.emails.send(".repeat(5_000),
      "postmark key " + "a-".repeat(49_000),
      "\n".repeat(99_000),
      ("send_email(" + "a".repeat(80) + "\n").repeat(1_000),
    ];
    const files = nasty.map((c, i) => f(`src/n${i}.ts`, c.slice(0, 100_000)));
    expect(validateFiles(files)).toBeNull();
    const t = performance.now();
    scanCode(files);
    expect(performance.now() - t).toBeLessThan(1500);
  });

  it("caps findings at 50 and says how many were cut", () => {
    const many = Array.from({ length: 60 }, (_, i) => `k${i} = "re_${gen(ALNUM, 9, 100 + i)}_${gen(ALNUM, 24, 200 + i)}"`).join("\n");
    const r = scanCode([f("src/many.ts", many)]);
    expect(r.findings).toHaveLength(50);
    expect(r.findings_truncated).toBe(10);
  });
});

describe("deliver_scan_comms_code over MCP", () => {
  async function connect() {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const server = createServer();
    await server.connect(a);
    const client = new Client({ name: "test", version: "1" });
    await client.connect(b);
    return client;
  }

  it("is listed as read-only with a description that says keys are masked", async () => {
    const client = await connect();
    const tool = (await client.listTools()).tools.find((t) => t.name === "deliver_scan_comms_code");
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(tool?.description).toContain("masked");
  });

  it("returns the standard envelope, masked", async () => {
    const client = await connect();
    const res = await client.callTool({ name: "deliver_scan_comms_code", arguments: { files: [f("src/e.ts", `const k = "${KEYS.sendgrid}";`)] } });
    const body = res.structuredContent as Record<string, unknown>;
    expect(Object.keys(body).slice(0, 3)).toEqual(["verdict", "findings", "next_tool"]);
    expect(body.verdict).toBe("block");
    expect(body.next_tool).toBe("deliver_scan_comms_code");
    expect(JSON.stringify(res)).not.toContain(KEYS.sendgrid.slice(3, -4));
  });

  it("returns a specific error for unscannable input", async () => {
    const client = await connect();
    const res = await client.callTool({ name: "deliver_scan_comms_code", arguments: { files: [f("a.png", "x")] } });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain("None of these files can be scanned");
  });

  it("passes clean code with no next tool", async () => {
    const client = await connect();
    const res = await client.callTool({ name: "deliver_scan_comms_code", arguments: { files: [f("src/a.ts", "export const x = 1;")] } });
    expect(res.structuredContent).toMatchObject({ verdict: "pass", findings: [], next_tool: null });
  });
});
