// Lint a local folder of real, sent marketing emails and print aggregate results.
//
//   npx tsx scripts/corpus.ts ../truvek-corpus
//
// The corpus holds real inbox content, so it lives outside the repo and this
// script prints counts and rule ids only, never email content.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { lint } from "../src/lint/index.js";

const dir = process.argv[2];
if (!dir) {
  console.error("Usage: npx tsx scripts/corpus.ts <folder of .html files>");
  process.exit(1);
}

const files = readdirSync(dir).filter((f) => f.endsWith(".html"));
const ruleHits = new Map<string, { severity: string; emails: number }>();
let passed = 0;

for (const f of files) {
  const report = lint(readFileSync(join(dir, f), "utf8"), { stage: "rendered", kind: "marketing", verbosity: "compact" });
  if (report.pass) passed++;
  for (const finding of report.findings) {
    const hit = ruleHits.get(finding.rule) ?? { severity: finding.severity, emails: 0 };
    hit.emails++;
    ruleHits.set(finding.rule, hit);
  }
}

console.log(`${files.length} emails, ${passed} pass (zero errors), ${files.length - passed} fail`);
console.log("Rule hits (emails affected):");
for (const [rule, hit] of [...ruleHits].sort((a, b) => b[1].emails - a[1].emails)) {
  console.log(`  ${hit.severity.padEnd(8)} ${String(hit.emails).padStart(4)}  ${rule}`);
}
