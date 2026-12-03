# Truvek Design MCP: working notes for Claude Code

## What this is
Agent-first MCP server. Agents describe email as a typed layout; we compile inbox-proof HTML per ESP dialect and lint any email HTML with explained findings. Users are agents first: tool descriptions, error messages and outputs are written for a model to act on without a human.

## Rules for changes
- Never weaken a lint rule to make output pass. Fix the compiler.
- Every new rule needs: id, severity, category, why, affects, fix, and a test that triggers it.
- Every compiler rendering choice gets a `decide()` entry explaining why.
- Compiled output for every dialect must pass `design_lint` with zero errors (enforced in tests).
- ESP syntax changes: update `dialects.ts` and the `verified` source/date.
- Keep tool names namespaced (`design_*`, `deliver_*`). Agents often connect Design and Comply side by side; Comply's tools are `check_message`, `classify_message`, `explain_rule` and `list_rules`.

## Security baseline (non-negotiable)
- No secret keys in code, CLAUDE.md, or any committed file. `.env` and local agent files are gitignored.
- Outbound fetches only through `safeFetch` (https, public IPs, size and time caps).
- DNS lookups only through `publicDns()` in `dns.ts` (public resolvers, never the host's, which also answers *.railway.internal).
- Rate limiting and auth stay on `/mcp`.
- No customer data is logged or stored.

## Relationship to Truvek Comply (decided 28 Nov 2026)
Design and Comply stay separate services. Do not port or merge code between them: Comply is Python, Design is TypeScript.
- Comply: https://truvek.io/comply/mcp (repo Truckling/truvek-comply). Design: https://truvek.io/design/mcp (this repo; Comply's service relays it here). Public requests to https://design.truvek.io/mcp get a 308 to that address (`MCP_REDIRECT_HOST` in `http.ts`; set it empty to switch off). Requests over the private network are never redirected.
- https://truvek.io/mcp is the combined endpoint. It lives in Comply's service and relays design_* and deliver_* calls here over Railway's private network, setting X-Real-IP to the caller's address, so rate limits stay per caller. Rate limits key on X-Real-IP, which Railway's edge overwrites; never the right-most X-Forwarded-For entry, which is a changing edge address.
- Every tool returns verdict, findings (rule, title, scope, line, fix) and next_tool first. Keep that shape in any new tool.
- The suite joins up in the website, the docs and `next_step`: after `design_compile` or `design_lint` passes for a marketing email, `next_step` points to Comply's `check_message`.
- Match Comply's auth model. Both run open with per-IP rate limits today; if Comply adds keys, Design uses the same scheme.

## Commands
npm run build · npm test · npm run dev (stdio) · npm run start:http

## Roadmap
1. `design_render_preview`: headless Chromium screenshots (light, dark, mobile) returned as images so agents can visually compare with the source screenshot.
2. `design_diff_against_screenshot`: structural comparison to the source screenshot.
3. `design_from_html`: reverse an existing ESP template into a layout for migration.
4. Consent and suppression schema tool (`data_*`), journey linter (`journey_*`).
