# Truvek Design MCP: working notes for Claude Code

## What this is
Agent-first MCP server. Agents describe email as a typed layout; we compile inbox-proof HTML per ESP dialect and lint any email HTML with explained findings. Users are agents first: tool descriptions, error messages and outputs are written for a model to act on without a human.

## Rules for changes
- Never weaken a lint rule to make output pass. Fix the compiler.
- Every new rule needs: id, severity, category, why, affects, fix, and a test that triggers it.
- Every compiler rendering choice gets a `decide()` entry explaining why.
- Compiled output for every dialect must pass `design_lint` with zero errors (enforced in tests).
- ESP syntax changes: update `dialects.ts` and the `verified` source/date.
- Keep tool names namespaced (`design_*`, `deliver_*`) so they sit beside Truvek Comply tools (`comply_*`) in one server.

## Security baseline (non-negotiable)
- No secret keys in code, CLAUDE.md, or any committed file. `.env` and local agent files are gitignored.
- Outbound fetches only through `safeFetch` (https, public IPs, size and time caps).
- Rate limiting and auth stay on `/mcp`.
- No customer data is logged or stored.

## Merging with Truvek Comply
Target shape: one remote MCP server at truvek.io exposing `comply_*`, `design_*` and `deliver_*` tools.
1. Move `src/` into the Comply repo as `packages/design` (or `src/design`) and export `registerDesignTools(server)` from `server.ts` instead of creating a new McpServer.
2. Call it from Comply's server factory so both tool sets share auth, rate limits and transport.
3. After `design_compile` passes, chain to the Comply pre-send check in `next_step`.

## Commands
npm run build · npm test · npm run dev (stdio) · npm run start:http

## Roadmap
1. `design_render_preview`: headless Chromium screenshots (light, dark, mobile) returned as images so agents can visually compare with the source screenshot.
2. `design_diff_against_screenshot`: structural comparison to the source screenshot.
3. `design_from_html`: reverse an existing ESP template into a layout for migration.
4. `deliver_check_domain`: live SPF, DKIM, DMARC and MX checks.
5. Consent and suppression schema tool (`data_*`), journey linter (`journey_*`).
6. Pin DNS in `safeFetch` via an undici dispatcher (rebinding protection).
