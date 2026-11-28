# Truvek Design: handoff for Claude Code

## Before you start (you, not Claude Code)

1. Unzip truvek-design.zip so the `truvek-design` folder sits next to your Truvek Comply repo, in the same parent folder.
2. In `truvek-design`, run `npm install` then `npm test`. All 23 tests should pass.
3. Open Claude Code in your **Truvek Comply** repo.
4. Paste everything below the line as your first message.
5. Claude Code will stop twice for your go-ahead: after its audit plan, and before anything goes public.

---

You are adding a finished, tested package called Truvek Design to the Truvek suite. Truvek Comply (this repo) is a Python package and MCP server behind truvek.io that checks email and SMS against spam and privacy law. Truvek Design is a TypeScript MCP server in `../truvek-design` that turns screenshots, Figma frames or briefs into inbox-proof email HTML and lints any email HTML with explained findings.

Read `../truvek-design/README.md`, `../truvek-design/CLAUDE.md` and `../truvek-design/docs/website-mockup.dc.html` first. Then audit this repo before changing anything.

Agents are the primary users of both products. Tool names, descriptions, errors and outputs must stay written for a model to act on without a human.

## Architecture decision (already made)

Comply is Python and Design is TypeScript. Do NOT port or merge the code into this repo. Instead:

- Design lives in its own GitHub repo, `truvek-design`, and deploys as its own Node service.
- Public endpoints: Comply stays where it is. Design is served at `https://truvek.io/design/mcp` (or a subdomain such as `design.truvek.io/mcp` if path routing is awkward on the current host). Tell me which, and why.
- The suite is unified at the website, docs and `next_step` level, not by sharing a process.

## Steps

Stop and show me a plan after step 1.

1. **Audit.** Report on: how and where truvek.io and the Comply MCP endpoint are hosted, the website's stack and repo location, CI, environment variables and secrets handling, auth and rate limiting on the Comply endpoint, and the Comply tool names. Propose a host for the Design Node service that fits (same provider if possible) and how `/design/mcp` routes to it.

2. **Design repo.** In `../truvek-design`:
   - Create the GitHub repo `truvek-design` (private for now) and push the existing `main` branch. CI is already in `.github/workflows/ci.yml`; confirm it goes green.
   - Fix the known DNS rebinding gap in `src/brand.ts`: pin the resolved IP for the actual connection with an undici dispatcher, and add a test.
   - Verify against current vendor docs and fix if wrong: Shopify Email `{{ unsubscribe_link }}` outputs a URL usable inside `href`; provider options in `src/deliver.ts` (Resend `headers`, SES v2 `Content.Simple.Headers`, Postmark `Headers`, SendGrid `headers`, Nodemailer `list`, Mailgun `h:` params).
   - Run `design_extract_brand` against truvek.io and two other public sites. Improve the colour and logo heuristics if the results are poor.
   - Update `next_step` text in `src/server.ts` and `src/lint/index.ts` so a passing marketing email points the agent to Comply's pre-send tool by its real name and endpoint.
   - Add a Dockerfile (or the host's equivalent), a health check on `/healthz`, and deployment config. Set `TRUVEK_API_KEYS` and `TRUST_PROXY` as host secrets, never in files.

3. **Deploy Design.** Deploy to the chosen host, route the public endpoint, and confirm `tools/list` returns all eight tools over Streamable HTTP. Match Comply's auth model: if Comply is open, Design runs in open mode with its built-in rate limit; if Comply uses keys, Design uses the same scheme.

4. **Website.** Build the Design page in the website's existing stack at `truvek.io/design`, following `docs/website-mockup.dc.html` for structure, copy and look:
   - Header with a Comply / Design suite switch on both pages, so the current Comply page gets the same switch.
   - Sections in order: hero with the AI-written snippet and lint result, the four-step loop, the rules table, platform tags, the eight tools, the suite band, footer.
   - The mockup is a design-canvas file. Use it as the visual and copy spec, then write plain semantic HTML and CSS in the site's own conventions.
   - Fonts: Schibsted Grotesk and JetBrains Mono. Never use Instrument Serif, Playfair Display, Fraunces, DM Serif Display, Inter, Geist, Space Grotesk or Poppins. No purple, no gradients, no Lucide icons.
   - Copy rules: Australian spelling, sentence case, no em dashes, no exclamation marks, no invented stats or testimonials, no "not just X, it's Y" phrasing.
   - Replace placeholder links with the real GitHub, endpoint and Comply URLs. Make it work at phone width.

5. **Docs.** Update this repo's README and the site so both products reference each other and show the combined agent loop: design_compile until lint passes, then the Comply check, then deliver_send_requirements if the app sends its own mail.

6. **Ship.** Work on a branch named `feat/design-suite` in each repo, commit in logical steps, and open a pull request per repo with a summary, test results and anything you could not verify. Stop before making `truvek-design` public, and ask me which licence to use (Comply is MIT; Design is currently marked private).

## Non-negotiables

- Never weaken a lint rule or change the compiler's rendering patterns to make a test pass. If something conflicts, stop and tell me.
- Compiled output for every dialect must lint with zero errors. All existing Comply tests must still pass.
- No secret keys in code, CLAUDE.md, agent files or any committed file. `.env` and local agent files are gitignored. Keys come from environment variables or host secrets only.
- Both public endpoints keep real auth or rate limiting. Nothing is protected by being hidden.
- Outbound fetches only go through `safeFetch` (https, public IPs, redirect re-validation, size and time caps).
- No customer email content or personal data is logged or stored.
