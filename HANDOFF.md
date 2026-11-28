# Handoff prompt for Claude Code

Paste everything below the line into Claude Code, opened in your Truvek Comply repo.
Before you do, unzip truvek-design.zip so the `truvek-design` folder sits next to the Comply repo (same parent folder).

---

You are merging a finished, tested package called Truvek Design into this repo (Truvek Comply, the compliance MCP behind truvek.io). The source is in `../truvek-design`. Read `../truvek-design/README.md` and `../truvek-design/CLAUDE.md` first, then inspect this repo's structure, MCP server setup, transport, auth, deployment and tests before changing anything.

Goal: one MCP server at truvek.io exposing the existing Comply tools plus the Design tools (`design_get_guide`, `design_get_schema`, `design_extract_brand`, `design_compile`, `design_lint`, `design_autofix`, `design_explain_rule`, `deliver_send_requirements`). Agents are the primary users, so tool names, descriptions and error messages stay agent-first.

Do this in order and stop to show me a plan after step 2:

1. Audit this repo: language, package manager, MCP SDK version, how tools are registered, transport (stdio, Streamable HTTP, SSE), auth, rate limiting, hosting, CI, test runner. Note any conflicts with the Design package (Node and SDK versions, zod version, ESM v CommonJS, lint config).
2. Propose where Design lives (e.g. `src/design/` or `packages/design/` if this is a monorepo) and how its tools plug into the existing server factory. Show me the plan and wait for my go-ahead.
3. Move the code across. Refactor `../truvek-design/src/server.ts` into an exported `registerDesignTools(server)` that registers onto this repo's existing McpServer instead of creating a new one. Drop Design's own `http.ts` and `stdio.ts` if this repo already has transports; keep its auth and rate limiting only where this repo lacks an equivalent.
4. Tool naming: keep `design_*` and `deliver_*`. If Comply tools are not namespaced, prefix them `comply_*` only if that will not break existing users; otherwise leave them and tell me.
5. Chain the suites: when `design_compile` or `design_lint` passes for a marketing email, make `next_step` tell the agent to run the Comply pre-send check, using its real tool name.
6. Bring the tests and fixtures across (`test/design.test.ts`, `test/fixtures/ai-generated.html`, `examples/promo-from-screenshot.json`) and adapt them to this repo's test runner. All existing Comply tests and all Design tests must pass. Compiled output for every dialect must lint with zero errors.
7. Make CI run typecheck, tests and build on every push and pull request (adapt `../truvek-design/.github/workflows/ci.yml` if there is no CI yet).
8. Update this repo's README and CLAUDE.md with the Design tools, the agent loop, and the roadmap from Design's CLAUDE.md.
9. Work on a new branch `feat/design-suite`, commit in logical steps, push, and open a pull request with a summary of the changes, test results and anything you could not verify.

Security baseline, non-negotiable:
- No secret keys in code, CLAUDE.md, agent files or any committed file. `.env` and local agent files gitignored. Keys from environment variables only.
- Remote endpoint keeps real auth and rate limiting; nothing protected by obscurity.
- Outbound fetches only through Design's `safeFetch` (https, public IPs only, redirect re-validation, size and time caps). Fix the noted DNS rebinding gap by pinning the resolved IP with an undici dispatcher.
- No customer email content or data logged or stored.

Known items to verify and report back on:
- Shopify Email: confirm `{{ unsubscribe_link }}` outputs a URL that works inside `href` (check Shopify's current custom Liquid docs). If it outputs a full link, change the dialect and its test.
- Provider SDK options in `deliver.ts` (Resend `headers`, SES v2 `Content.Simple.Headers`, Postmark `Headers`, SendGrid `headers`, Nodemailer `list`, Mailgun `h:` params): check each against current docs and correct anything out of date.
- `design_extract_brand` was never run against a live site. Test it on truvek.io and two other public sites and fix the colour and logo heuristics if results are poor.

Do not change the Design compiler's rendering patterns or weaken lint rules to make tests pass. If something conflicts, stop and tell me.
