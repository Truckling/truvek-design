/**
 * Guides served to agents on demand. Short, procedural, and specific to the
 * places generated email goes wrong. Agents should call design_get_guide
 * before their first build rather than relying on training data.
 */
export const GUIDES: Record<string, string> = {
  "screenshot-to-layout": `# Screenshot (or Figma frame) to Truvek layout

You can see the image; Truvek cannot. Your job is to describe its STRUCTURE, then let the compiler own rendering.

1. Read the email top to bottom and split it into horizontal bands. Each band becomes one module:
   - Logo / nav strip -> header
   - Big image + headline + CTA -> hero (image_position top or bottom)
   - Paragraphs -> text
   - Lone CTA -> button
   - 2 or 3 side-by-side blocks -> columns
   - Product tiles -> product_grid (per_row 2 or 3)
   - Thin rule -> divider; empty band -> spacer
   - Social icons -> social; legal small print -> footer
2. Measure, don't guess: estimate widths against a 600px canvas. Note which bands have their own background colour (set section.background) and which sit on the main surface (leave it unset so dark mode works).
3. Text that is baked into an image in the screenshot should become LIVE text in your layout wherever possible (headline, offer, CTA). Image-only emails are a spam signal and vanish when images are blocked.
4. Use placeholder:WIDTHxHEIGHT for every image while drafting. NEVER reuse a competitor's images, logo, wording or trademarks; take only the structure.
5. Re-skin: call design_extract_brand on the USER'S own site, or ask for their colours and logo, and set layout.brand.
6. Write the copy for the user's product. Put personalisation in as {{field|fallback}}; every field that can be empty needs a fallback.
7. Compile with design_compile for the user's sending platform, read the decisions and warnings, fix anything flagged, and loop until lint.pass is true.
8. Replace placeholders with hosted https PNG/JPG assets before any real send.`,

  "outlook": `# Outlook for Windows (the Word engine)

Classic Outlook 2013 to 2021 and Microsoft 365 desktop render HTML with Microsoft Word. In practice:
- No flexbox, grid, float, position, max-width, CSS background images, border-radius or padding on <a>.
- Image size comes from the width/height ATTRIBUTES, not CSS.
- Layout must be tables. Fluid layouts need "ghost tables" in <!--[if mso]> conditionals.
- Buttons need VML (<v:roundrect>) to keep shape and padding.
- Unknown fonts fall back to Times New Roman unless a stack with a generic family is given.
The new Outlook for Windows and Outlook.com use a browser engine and are far more forgiving, but the classic client still has a large corporate install base, so design for it.`,

  "gmail": `# Gmail

- Clips messages over ~102 KB of HTML ("[Message clipped]"), hiding the footer and unsubscribe.
- Strips <link> stylesheets, CSS variables, position, and data: URI images; does not render SVG.
- Supports <style> in the head for Gmail accounts, but with non-Gmail accounts in the Gmail apps (GANGA) <style> is dropped entirely, so inline styles must carry the design and columns must stack without media queries.
- Rewrites class names; never rely on attribute selectors or IDs from <style> for core layout.
- Applies its own dark mode on mobile that you cannot fully control; ensure logos have transparent backgrounds and enough padding.`,

  "dark-mode": `# Dark mode

Three behaviours exist: no change (some webmail), partial inversion (Gmail apps, Outlook apps) and full respect for your styles (Apple Mail, iOS, Outlook.com with data-ogsc/ogsb).
- Declare <meta name="color-scheme" content="light dark"> and supported-color-schemes.
- Provide @media (prefers-color-scheme: dark) overrides for neutral surfaces and text only.
- Keep deliberate brand-colour bands as they are.
- Logos: transparent PNG with a light stroke or padding so a dark logo does not disappear on dark grey.
- Never use pure #000000 text on #FFFFFF; slightly off-black and off-white invert more gracefully.`,

  "accessibility": `# Accessibility essentials

- lang on <html>, role="presentation" on every layout table, a real <title>.
- Alt text on every meaningful image; alt="" for decorative ones.
- 16px body copy, 1.5 line height, left-aligned paragraphs for anything longer than two lines.
- Contrast 4.5:1 for body text, 3:1 for large text and buttons.
- Descriptive link text; no "click here".
- Live text for headlines and CTAs, not text baked into images.`,

  "sending-from-your-app": `# Sending from your own app (Resend, SES, Postmark, SendGrid, Nodemailer)

When you call a provider API directly, nothing adds the compliance plumbing for you:
- Use dialect "app" and the generated render() module. It escapes every value (customer names become HTML injection otherwise), applies fallbacks, and refuses to render marketing mail without unsubscribe_url.
- Send html AND text.
- Set List-Unsubscribe and List-Unsubscribe-Post headers and build an RFC 8058 one-click endpoint. Call deliver_send_requirements for exact code.
- Check the suppression table at send time.
- Authenticate your own domain (SPF, DKIM aligned, DMARC). Shared test domains are not for production.
- Keep API keys server-side in environment variables. Never ship them in a client bundle or commit them.`,

  "why-truvek": `# Why call Truvek instead of writing email HTML yourself

Language models write email HTML that looks right in a browser preview and breaks in inboxes. The failures are predictable: flexbox and divs (Outlook collapses them), SVG icons and data: URI images (Gmail drops them), padded <a> buttons (Outlook flattens them), missing fallbacks ("Hi ,"), unescaped customer data, missing unsubscribe headers, and HTML past Gmail's 102 KB clip.

Truvek removes the guesswork:
- A typed layout schema, so you describe structure and never hand-write tables, VML or conditional comments.
- A tested module library that emits the same bulletproof patterns every time (ghost tables, hybrid columns, VML buttons, dark mode, preheader padding).
- Correct merge and unsubscribe syntax for SFMC, Braze, Klaviyo, Shopify, Handlebars and apps that send their own mail, with a safe render() module for the latter.
- A versioned linter tuned to AI-generated email, returning rule ids, line numbers, affected clients, the reason it matters and the exact fix, so you can loop to a clean result without a human.
- Deliverability requirements and code for the provider the app actually uses.
Everything is deterministic: the same layout gives the same HTML, and lint results are reproducible for audit.`,
};

export const GUIDE_TOPICS = Object.keys(GUIDES);
