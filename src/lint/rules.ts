/**
 * The Truvek email ruleset.
 *
 * Each rule carries the reasoning an agent needs to act without guessing:
 * what breaks, where, why, and the exact fix. This is the part a plain prompt
 * cannot reproduce reliably: it is versioned, deterministic, and tuned to the
 * mistakes AI coding tools actually make when they generate email.
 */
export type Severity = "error" | "warning" | "info";
export type Category =
  | "codegen-leftovers"
  | "outlook"
  | "gmail"
  | "mobile"
  | "dark-mode"
  | "accessibility"
  | "images"
  | "links"
  | "structure"
  | "merge-fields"
  | "compliance"
  | "deliverability"
  | "security";

export interface Rule {
  id: string;
  title: string;
  severity: Severity;
  category: Category;
  why: string;
  affects: string[];
  fix: string;
  autofix?: boolean;
  bad?: string;
  good?: string;
}

export const RULESET_VERSION = "2026.11.1";

const R = (r: Rule) => r;

export const RULES: Record<string, Rule> = Object.fromEntries(
  [
    // ---- Leftovers from code generation (the novice CRM special) ----
    R({
      id: "unrendered-template-literal",
      title: "Unrendered JavaScript template literal",
      severity: "error",
      category: "codegen-leftovers",
      why: "A literal ${...} in the final HTML means the string was built with normal quotes instead of backticks, or the template was escaped twice. Recipients see raw code.",
      affects: ["All clients"],
      fix: "Render through a template engine or the Truvek render() module instead of string concatenation, and lint the rendered output before sending.",
      bad: "<p>Hi ${user.firstName}</p>",
      good: "<p>Hi {{first_name|there}}</p> compiled and rendered with data",
    }),
    R({
      id: "unrendered-merge-tag",
      title: "Merge tag left in a rendered email",
      severity: "error",
      category: "codegen-leftovers",
      why: "When linting a rendered (stage=rendered) email, any {{ }}, {% %} or %% %% token means personalisation failed and the reader sees template syntax.",
      affects: ["All clients"],
      fix: "Check the data passed to the renderer contains every merge field, or add fallbacks. Lint with stage=template when checking an unrendered template.",
    }),
    R({
      id: "leaked-js-value",
      title: "JavaScript value leaked into copy",
      severity: "error",
      category: "codegen-leftovers",
      why: "Strings like 'undefined', 'null', 'NaN', '[object Object]' or 'Invalid Date' in visible copy mean a missing or wrongly typed value was interpolated. This is the single most common visible bug in AI-generated CRMs.",
      affects: ["All clients"],
      fix: "Validate the data object before rendering, provide fallbacks for optional fields, and format dates and currency explicitly (Intl.DateTimeFormat / Intl.NumberFormat with en-AU).",
      bad: "Hi undefined, your order of NaN items ships Invalid Date",
    }),
    R({
      id: "react-attribute-leftover",
      title: "React/JSX attribute in email HTML",
      severity: "warning",
      category: "codegen-leftovers",
      why: "className, htmlFor or style={{...}} survive when JSX is pasted or serialised incorrectly. Email clients ignore them, so styles silently disappear.",
      affects: ["All clients"],
      fix: "Use class= and inline style strings, or compile the layout with Truvek so no JSX reaches the HTML.",
    }),
    R({
      id: "tailwind-classes",
      title: "Utility CSS classes without inlined styles",
      severity: "error",
      category: "codegen-leftovers",
      why: "Tailwind-style classes (flex, px-4, text-gray-700) depend on a stylesheet. Gmail strips <link> stylesheets and many clients drop <style> blocks, so the email arrives unstyled.",
      affects: ["Gmail", "Outlook", "Yahoo", "Most webmail"],
      fix: "Inline every visual style. If you use Tailwind for email, run it through an inliner, then lint the output. Better: compile from a Truvek layout.",
    }),

    // ---- Unsupported elements ----
    R({
      id: "script-tag",
      title: "<script> in email",
      severity: "error",
      category: "security",
      why: "Every email client strips JavaScript, and its presence is a strong spam and phishing signal that can send the message to junk.",
      affects: ["All clients", "Spam filters"],
      fix: "Remove all scripts. Interactivity in email must be CSS-only (and even that is limited). JSON-LD (type=\"application/ld+json\", Gmail's schema.org markup for promotions and actions) is data, not code, and is allowed.",
      autofix: true,
    }),
    R({
      id: "form-element",
      title: "Forms, inputs or <button> elements",
      severity: "error",
      category: "structure",
      why: "Forms are disabled or stripped by Gmail and Outlook, and <button> elements do nothing without JavaScript. Readers see a control that cannot be used.",
      affects: ["Gmail", "Outlook", "Most clients"],
      fix: "Replace with a link to a hosted page. For buttons use a bulletproof button (VML for Outlook plus padded <a>).",
    }),
    R({
      id: "embedded-media",
      title: "iframe, video, audio, object or embed",
      severity: "error",
      category: "structure",
      why: "These are stripped by nearly every client. Video in email only works in Apple Mail and needs an image fallback.",
      affects: ["Gmail", "Outlook", "Yahoo"],
      fix: "Use a linked thumbnail image (with a play icon baked into the image) pointing to the hosted video.",
    }),
    R({
      id: "inline-svg",
      title: "Inline <svg>",
      severity: "error",
      category: "images",
      why: "Gmail and Outlook do not render SVG. Icons generated by code tools (Lucide, Heroicons) vanish entirely.",
      affects: ["Gmail", "Outlook for Windows", "Yahoo"],
      fix: "Export icons to PNG at 2x size, host them, and use <img> with width/height attributes.",
    }),
    R({
      id: "external-stylesheet",
      title: "External stylesheet <link>",
      severity: "error",
      category: "gmail",
      why: "Gmail, Outlook and most webmail ignore linked stylesheets. Anything not inlined is lost. Web font stylesheets (Google Fonts, Adobe Fonts and other font hosts, or a self-hosted file under a fonts or typography path) are not flagged: Apple Mail loads them and other clients fall back, which webfont-no-fallback checks.",
      affects: ["Gmail", "Outlook", "Yahoo"],
      fix: "Inline styles on each element. Keep a <style> block only for media queries and dark mode enhancements.",
    }),

    // ---- CSS support ----
    R({
      id: "css-flex-grid",
      title: "Flexbox or CSS grid layout",
      severity: "error",
      category: "outlook",
      why: "Outlook for Windows renders with Microsoft Word and ignores display:flex and display:grid, so columns collapse into a single stacked mess. Gmail also drops grid in many contexts. AI tools reach for flexbox by default.",
      affects: ["Outlook for Windows (2013 to 2021 and classic 365)", "Gmail (partial)", "Older Android"],
      fix: "Use role=\"presentation\" tables, or hybrid inline-block columns wrapped in Outlook ghost tables (what Truvek's columns module emits).",
    }),
    R({
      id: "css-position",
      title: "position: absolute/fixed/sticky",
      severity: "error",
      category: "gmail",
      why: "Gmail strips position values and Outlook ignores them, so overlaid text lands somewhere unpredictable or disappears. Blocks hidden with display:none, and empty blocks (no text, no image bigger than a 1px pixel), are not flagged, because nothing visible moves when the position is stripped.",
      affects: ["Gmail", "Outlook"],
      fix: "Bake overlaid text into the image (with the text repeated in alt text) or use a VML background for Outlook with a table cell background elsewhere.",
    }),
    R({
      id: "css-variables",
      title: "CSS custom properties var(--x)",
      severity: "error",
      category: "gmail",
      why: "Gmail and Outlook do not support CSS variables, so every property using var() is dropped. Design-system code copied into email commonly does this.",
      affects: ["Gmail", "Outlook", "Yahoo"],
      fix: "Resolve variables to literal values at build time.",
    }),
    R({
      id: "css-modern-units",
      title: "rem, vw/vh or calc()",
      severity: "warning",
      category: "outlook",
      why: "Outlook for Windows ignores rem, viewport units and calc(); some webmail clients rewrite them. Sizes fall back to defaults.",
      affects: ["Outlook for Windows", "Some webmail"],
      fix: "Use px for font sizes, spacing and widths.",
    }),
    R({
      id: "css-background-image",
      title: "CSS background-image without VML fallback",
      severity: "warning",
      category: "outlook",
      why: "Outlook for Windows ignores CSS background images. Text designed to sit on the image ends up on a blank or white cell, often unreadable.",
      affects: ["Outlook for Windows"],
      fix: "Set a solid background-color that keeps text readable, and add a VML <v:rect> fill for Outlook if the image matters.",
    }),
    R({
      id: "css-float",
      title: "float used for layout",
      severity: "warning",
      category: "outlook",
      why: "Outlook ignores float on most elements, so side-by-side layouts stack or overlap.",
      affects: ["Outlook for Windows"],
      fix: "Use table cells or hybrid columns. align=\"left|right\" on a table is the email-safe float.",
    }),
    R({
      id: "css-unsupported-misc",
      title: "Poorly supported CSS (gap, object-fit, transform, animation, box-shadow, filter)",
      severity: "info",
      category: "outlook",
      why: "These degrade silently in Outlook and partly in Gmail. Fine as progressive enhancement, but never load-bearing.",
      affects: ["Outlook for Windows", "Gmail (partial)"],
      fix: "Make sure the email still reads correctly with these properties removed.",
    }),
    R({
      id: "div-maxwidth-no-ghost",
      title: "max-width layout without Outlook ghost table",
      severity: "warning",
      category: "outlook",
      why: "Outlook for Windows ignores max-width, so a 600px max-width div stretches across the full reading pane (often 1200px+), wrecking line lengths and images.",
      affects: ["Outlook for Windows"],
      fix: "Wrap the container in <!--[if mso]><table width=\"600\"><tr><td><![endif]--> ... <!--[if mso]></td></tr></table><![endif]-->.",
      autofix: false,
    }),
    R({
      id: "anchor-button-no-vml",
      title: "Padded link button without Outlook VML",
      severity: "info",
      category: "outlook",
      why: "Outlook for Windows drops padding and border-radius on <a>, so a styled button becomes a thin text link with a coloured strip behind the text.",
      affects: ["Outlook for Windows"],
      fix: "Use a bulletproof button: a VML <v:roundrect> in an mso conditional plus the padded <a> for other clients.",
    }),

    // ---- Images ----
    R({
      id: "img-data-uri",
      title: "Base64 data: URI image",
      severity: "error",
      category: "images",
      why: "Gmail blocks data: URI images and Outlook often shows them as attachments. They also bloat the HTML toward Gmail's ~102 KB clipping limit. Code tools embed images this way because it 'works' in a browser preview.",
      affects: ["Gmail", "Outlook", "Yahoo"],
      fix: "Upload images to a CDN or object storage (S3, R2, Supabase Storage with a public bucket) and reference the https URL.",
    }),
    R({
      id: "img-svg-src",
      title: "SVG image file",
      severity: "error",
      category: "images",
      why: "Gmail and Outlook do not render .svg images. Logos exported as SVG for the website are the usual culprit.",
      affects: ["Gmail", "Outlook"],
      fix: "Export to PNG at 2x the display size and set width/height attributes to the display size.",
    }),
    R({
      id: "img-missing-alt",
      title: "Image without alt attribute",
      severity: "error",
      category: "accessibility",
      why: "Images are blocked by default in many Outlook installs and corporate gateways. Without alt text the reader sees nothing, and screen readers read out the file name.",
      affects: ["Outlook (images off)", "Screen readers"],
      fix: "Describe the image's content or purpose in alt. Use alt=\"\" only for decorative spacers and dividers.",
    }),
    R({
      id: "img-missing-width",
      title: "Image without width attribute",
      severity: "warning",
      category: "outlook",
      why: "Outlook for Windows ignores CSS width and renders images at their natural pixel size. A 1200px retina image blows out the layout.",
      affects: ["Outlook for Windows"],
      fix: "Add width=\"DISPLAY_WIDTH\" as an HTML attribute, plus style=\"width:100%;max-width:DISPLAY_WIDTHpx;height:auto\" for fluid mobile behaviour.",
    }),
    R({
      id: "img-not-block",
      title: "Image not display:block",
      severity: "info",
      category: "images",
      why: "Inline images sit on the text baseline, which leaves a small gap below them in Gmail and Outlook.com, visible as white lines between stacked images.",
      affects: ["Gmail", "Outlook.com"],
      fix: "Add display:block and border:0 to image styles.",
      autofix: true,
    }),
    R({
      id: "img-insecure-or-local",
      title: "Image from http, localhost, a private network or a relative path",
      severity: "error",
      category: "images",
      why: "Relative and localhost images only work on the developer's machine. http images trigger mixed-content blocking and security warnings in several clients.",
      affects: ["All clients"],
      fix: "Host images on a public https URL.",
    }),
    R({
      id: "img-placeholder",
      title: "Placeholder image still in place",
      severity: "warning",
      category: "images",
      why: "Placeholder services are fine while drafting from a screenshot but must never reach customers.",
      affects: ["All clients"],
      fix: "Replace with the brand's own hosted assets. Never reuse a competitor's images.",
    }),
    R({
      id: "image-heavy",
      title: "Mostly image, little live text",
      severity: "warning",
      category: "deliverability",
      why: "Image-only or image-heavy emails are a classic spam signal and show as blank boxes when images are blocked.",
      affects: ["Spam filters", "Outlook (images off)"],
      fix: "Keep headlines, offers and calls to action as live HTML text. Aim for real body copy alongside imagery.",
    }),

    // ---- Links ----
    R({
      id: "link-empty",
      title: "Empty, # or javascript: link",
      severity: "error",
      category: "links",
      why: "Placeholder links are a broken experience and javascript: links are a phishing signal. Code tools often leave href=\"#\".",
      affects: ["All clients", "Spam filters"],
      fix: "Point every link to a real absolute URL.",
    }),
    R({
      id: "link-relative-or-local",
      title: "Relative, localhost or preview-deploy link",
      severity: "error",
      category: "links",
      why: "Relative links have no base in email. localhost, 127.0.0.1, private IPs, ngrok tunnels and Vercel/Netlify preview URLs work for the developer and break for everyone else.",
      affects: ["All clients"],
      fix: "Use the production domain. Build URLs from an APP_URL environment variable that is set per environment.",
    }),
    R({
      id: "link-http",
      title: "Non-https link",
      severity: "warning",
      category: "links",
      why: "Insecure links reduce trust, can trigger warnings, and are weighed by some spam filters.",
      affects: ["Spam filters", "Security gateways"],
      fix: "Use https for every link.",
    }),
    R({
      id: "link-text-vague",
      title: "Vague link text ('click here', 'here', 'read more')",
      severity: "info",
      category: "accessibility",
      why: "Screen reader users often navigate by a list of links. 'Click here' out of context tells them nothing.",
      affects: ["Screen readers"],
      fix: "Make the link text describe the destination, e.g. 'View your order'.",
    }),

    // ---- Structure ----
    R({
      id: "missing-doctype",
      title: "Missing <!DOCTYPE html>",
      severity: "warning",
      category: "structure",
      why: "Without a doctype some clients render in quirks mode, changing box sizing, line heights and image gaps.",
      affects: ["Outlook.com", "Yahoo", "Some Android"],
      fix: "Start the document with <!DOCTYPE html>.",
      autofix: true,
    }),
    R({
      id: "missing-lang",
      title: "Missing lang attribute",
      severity: "warning",
      category: "accessibility",
      why: "Screen readers pick pronunciation from lang. Without it, Australian English copy may be read with the wrong voice or language.",
      affects: ["Screen readers"],
      fix: "Add lang=\"en-AU\" (or the right locale) to <html>.",
      autofix: true,
    }),
    R({
      id: "missing-meta",
      title: "Missing charset, viewport or color-scheme meta",
      severity: "warning",
      category: "mobile",
      why: "Without charset, curly quotes and dashes become mojibake (â€™). Without viewport, iOS renders the email zoomed out. Without color-scheme, Apple Mail and Outlook apps apply their own dark-mode inversion.",
      affects: ["iOS Mail", "Apple Mail", "Outlook apps", "Android"],
      fix: "Add <meta charset=\"utf-8\">, <meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"> and <meta name=\"color-scheme\" content=\"light dark\">.",
      autofix: true,
    }),
    R({
      id: "missing-title",
      title: "Missing <title>",
      severity: "info",
      category: "accessibility",
      why: "Shown in 'view in browser' tabs and read by some assistive tech.",
      affects: ["Browsers", "Screen readers"],
      fix: "Set <title> to the subject line.",
      autofix: true,
    }),
    R({
      id: "table-no-role",
      title: "Layout table without role=\"presentation\"",
      severity: "warning",
      category: "accessibility",
      why: "Screen readers announce layout tables as data tables ('table with 3 rows and 1 column') for every nested table, which makes the email exhausting to listen to.",
      affects: ["Screen readers"],
      fix: "Add role=\"presentation\" to every table used for layout.",
      autofix: true,
    }),
    R({
      id: "table-no-reset",
      title: "Table without cellpadding/cellspacing/border reset",
      severity: "info",
      category: "outlook",
      why: "Outlook and older clients apply default cell spacing and borders, adding unexpected gaps.",
      affects: ["Outlook for Windows", "Older webmail"],
      fix: "Add cellpadding=\"0\" cellspacing=\"0\" border=\"0\" to layout tables.",
      autofix: true,
    }),
    R({
      id: "too-wide",
      title: "Fixed width over 640px",
      severity: "warning",
      category: "mobile",
      why: "Preview panes in Outlook and Gmail are often narrower than 640px, causing horizontal scrolling, and fixed widths do not shrink on phones.",
      affects: ["Outlook", "Gmail", "Mobile clients"],
      fix: "Use a 600px max-width container that is fluid below that.",
    }),
    R({
      id: "missing-preheader",
      title: "No preheader text",
      severity: "warning",
      category: "deliverability",
      why: "Without a preheader the inbox preview shows whatever text comes first, often 'View in browser', alt text or the nav links. It is free real estate next to the subject line.",
      affects: ["Gmail", "Apple Mail", "Outlook", "Mobile inboxes"],
      fix: "Add a hidden preheader div as the first element in <body>, padded with &#847;&zwnj;&nbsp; so body text is not pulled in.",
    }),
    R({
      id: "no-dark-mode-styles",
      title: "No dark mode handling",
      severity: "info",
      category: "dark-mode",
      why: "Apple Mail, iOS and Outlook apps will auto-invert or partially invert colours. Without explicit dark styles you get dark text on dark backgrounds and black logos on dark grey.",
      affects: ["Apple Mail", "iOS Mail", "Outlook apps", "Outlook.com"],
      fix: "Add color-scheme meta, a prefers-color-scheme block, Outlook.com [data-ogsc]/[data-ogsb] rules, and logos with transparent backgrounds that read on both.",
    }),
    R({
      id: "font-too-small",
      title: "Body text under 14px",
      severity: "info",
      category: "mobile",
      why: "iOS bumps text under 13px (unless disabled), breaking layouts, and small text fails readability on phones where most email is opened.",
      affects: ["iOS Mail", "Mobile clients"],
      fix: "Use 16px for body copy, 13px minimum for footers.",
    }),
    R({
      id: "low-contrast",
      title: "Text colour contrast below WCAG AA",
      severity: "warning",
      category: "accessibility",
      why: "Contrast under 4.5:1 for body text (3:1 for large text) is hard to read on phones outdoors and for low-vision readers. Muted grey footers and brand-colour buttons are common offenders.",
      affects: ["All readers"],
      fix: "Darken the text or lighten the background until the ratio meets 4.5:1.",
    }),
    R({
      id: "webfont-no-fallback",
      title: "Web font without a fallback stack",
      severity: "warning",
      category: "outlook",
      why: "Outlook for Windows falls back to Times New Roman when the first font is unavailable and no generic fallback is given. Most clients do not load web fonts at all.",
      affects: ["Outlook for Windows", "Gmail"],
      fix: "End every font-family with email-safe fonts and a generic family, e.g. 'Brand Sans', Helvetica, Arial, sans-serif.",
    }),

    // ---- Size ----
    R({
      id: "gmail-clip",
      title: "HTML over Gmail's ~102 KB clip limit",
      severity: "error",
      category: "gmail",
      why: "Gmail truncates messages over roughly 102 KB and shows '[Message clipped] View entire message'. The hidden part usually includes the footer and unsubscribe link, which hurts compliance and opens are under-counted because the tracking pixel is cut.",
      affects: ["Gmail (web and apps)"],
      fix: "Remove comments, unused CSS and duplicated inline styles; host images instead of embedding; split long content.",
    }),
    R({
      id: "gmail-clip-near",
      title: "HTML close to Gmail's clip limit",
      severity: "warning",
      category: "gmail",
      why: "ESPs add tracking links and pixels at send time, often 5 to 15 KB. Templates over ~85 KB frequently clip once sent.",
      affects: ["Gmail"],
      fix: "Keep templates under ~85 KB before ESP processing.",
    }),

    // ---- Merge fields ----
    R({
      id: "merge-no-fallback",
      title: "Personalisation without a fallback",
      severity: "warning",
      category: "merge-fields",
      why: "When the field is empty the reader gets 'Hi ,' or a broken sentence. Novice CRMs rarely have complete profile data.",
      affects: ["All recipients with missing data"],
      fix: "Add a default: Liquid {{ first_name | default: 'there' }}, Handlebars {{#if first_name}}...{{else}}there{{/if}}, AMPscript IIF(Empty(...)).",
    }),
    R({
      id: "merge-mixed-dialects",
      title: "Mixed template languages",
      severity: "error",
      category: "merge-fields",
      why: "AMPscript, Liquid and Handlebars in one template means part of it will not render in any single ESP. This happens when templates are copied between platforms or generated from mixed examples.",
      affects: ["All ESPs"],
      fix: "Pick the target ESP and compile with that dialect.",
    }),
    R({
      id: "merge-unbalanced",
      title: "Unbalanced template tags",
      severity: "error",
      category: "merge-fields",
      why: "An unclosed {% if %}, {{#if}} or %%[ block causes the ESP to reject the template or render nothing after it.",
      affects: ["All ESPs"],
      fix: "Close every block tag; prefer the compiler's generated tags over hand-written logic.",
    }),
    R({
      id: "klaviyo-unsubscribe-in-href",
      title: "Klaviyo {% unsubscribe %} used inside href",
      severity: "error",
      category: "merge-fields",
      why: "{% unsubscribe %} renders a full <a> tag. Inside an href it produces broken markup and an unclickable unsubscribe, a compliance failure.",
      affects: ["Klaviyo"],
      fix: "Use {% unsubscribe_link %}, which outputs only the URL.",
    }),

    // ---- Compliance (lightweight; Truvek Comply does the full check) ----
    R({
      id: "missing-unsubscribe",
      title: "No unsubscribe link in a marketing email",
      severity: "error",
      category: "compliance",
      why: "Australia's Spam Act 2003 requires a functional unsubscribe in every commercial message, honoured within 5 working days. Gmail and Yahoo also require one-click unsubscribe for bulk senders and will throttle or reject mail without it.",
      affects: ["Legal exposure (ACMA)", "Gmail", "Yahoo"],
      fix: "Add a visible unsubscribe link in the footer and send List-Unsubscribe plus List-Unsubscribe-Post headers. Run Truvek Comply's check_message (comply_check_message on https://truvek.io/mcp) for the full regulatory check.",
    }),
    R({
      id: "missing-sender-identification",
      title: "No sender identification in footer",
      severity: "warning",
      category: "compliance",
      why: "The Spam Act requires commercial messages to clearly identify the organisation that authorised them and how to contact it. CAN-SPAM requires a postal address.",
      affects: ["Legal exposure"],
      fix: "Add legal or trading name, address and a contact method to the footer.",
    }),
  ].map((r) => [r.id, r]),
);
