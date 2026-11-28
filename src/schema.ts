import { z } from "zod";

/**
 * Truvek Design layout schema.
 *
 * Agents never write email HTML directly. They describe the email as a list of
 * typed modules, and the compiler owns every client-rendering decision. Text
 * props accept a deliberately tiny markup subset so nothing unsafe or
 * unrenderable can leak through:
 *   **bold**, [link text](https://url), line breaks (\n), and merge fields
 *   written neutrally as {{field|fallback}} (compiled per ESP dialect).
 */

const url = z
  .string()
  .min(1)
  .describe("Absolute https URL, a merge field like {{order_url|https://example.com}}, or mailto:/tel:");

const imageSrc = z
  .string()
  .min(1)
  .describe(
    "Absolute https URL to a hosted PNG/JPG/GIF. Use 'placeholder:WIDTHxHEIGHT' while drafting from a screenshot. Never a data: URI, SVG, relative path or localhost.",
  );

const hex = z.string().regex(/^#([0-9a-fA-F]{6})$/, "Use 6-digit hex, e.g. #1A2B3C");

export const ImageSchema = z.object({
  src: imageSrc,
  alt: z.string().describe("Required. Describe the content. Use an empty string only for purely decorative images."),
  width: z.number().int().positive().max(1200).describe("Rendered width in px (Outlook ignores CSS width, so this is required)."),
  height: z.number().int().positive().optional(),
  href: url.optional(),
});

export const ButtonSchema = z.object({
  label: z.string().min(1).max(40),
  href: url,
  style: z.enum(["primary", "secondary"]).default("primary"),
});

const align = z.enum(["left", "center", "right"]).default("left");

const sectionBase = {
  id: z.string().optional().describe("Optional stable id so agents can patch a single section later."),
  background: hex.optional(),
  padding: z.enum(["none", "sm", "md", "lg"]).default("md"),
};

export const HeaderModule = z.object({
  type: z.literal("header"),
  ...sectionBase,
  logo: ImageSchema.optional().describe("Defaults to brand.logo."),
  align: align.default("center"),
  links: z.array(z.object({ label: z.string(), href: url })).max(4).optional(),
});

export const HeroModule = z.object({
  type: z.literal("hero"),
  ...sectionBase,
  image: ImageSchema.optional(),
  image_position: z.enum(["top", "bottom"]).default("top"),
  eyebrow: z.string().max(60).optional(),
  headline: z.string().min(1).max(120),
  body: z.string().max(600).optional(),
  button: ButtonSchema.optional(),
  align: align.default("center"),
  text_color: hex.optional(),
});

export const TextModule = z.object({
  type: z.literal("text"),
  ...sectionBase,
  heading: z.string().max(120).optional(),
  body: z.string().min(1).max(4000),
  align,
});

export const ButtonModule = z.object({
  type: z.literal("button"),
  ...sectionBase,
  button: ButtonSchema,
  align: align.default("center"),
  full_width_mobile: z.boolean().default(true),
});

export const ImageModule = z.object({
  type: z.literal("image"),
  ...sectionBase,
  image: ImageSchema,
  full_bleed: z.boolean().default(false),
  caption: z.string().max(200).optional(),
});

const Column = z.object({
  image: ImageSchema.optional(),
  heading: z.string().max(80).optional(),
  body: z.string().max(400).optional(),
  button: ButtonSchema.optional(),
});

export const ColumnsModule = z.object({
  type: z.literal("columns"),
  ...sectionBase,
  columns: z.array(Column).min(2).max(3),
  align: align,
  stack_on_mobile: z.boolean().default(true),
});

export const ProductGridModule = z.object({
  type: z.literal("product_grid"),
  ...sectionBase,
  heading: z.string().max(80).optional(),
  per_row: z.union([z.literal(2), z.literal(3)]).default(2),
  items: z
    .array(
      z.object({
        image: ImageSchema,
        name: z.string().max(80),
        price: z.string().max(30).optional(),
        href: url,
        cta: z.string().max(24).optional(),
      }),
    )
    .min(1)
    .max(12),
});

export const DividerModule = z.object({
  type: z.literal("divider"),
  ...sectionBase,
  color: hex.optional(),
});

export const SpacerModule = z.object({
  type: z.literal("spacer"),
  id: z.string().optional(),
  background: hex.optional(),
  height: z.number().int().min(4).max(120).default(24),
});

export const SocialModule = z.object({
  type: z.literal("social"),
  ...sectionBase,
  align: align.default("center"),
  links: z
    .array(
      z.object({
        network: z.string().max(30),
        href: url,
        icon: ImageSchema.optional().describe("Hosted PNG icon (24 to 32px). Without it a text link is rendered."),
      }),
    )
    .min(1)
    .max(8),
});

export const FooterModule = z.object({
  type: z.literal("footer"),
  ...sectionBase,
  company_name: z.string().min(1).describe("Legal or trading name of the sender (Spam Act 2003 s17 sender identification)."),
  address: z.string().min(1).describe("Physical or postal address (CAN-SPAM requires one; good practice everywhere)."),
  contact: z.string().optional().describe("How to contact the sender, e.g. email or URL."),
  reason: z.string().optional().describe("Why the recipient is receiving this, e.g. 'You signed up at example.com'."),
  unsubscribe_label: z.string().default("Unsubscribe"),
  preferences_url: url.optional(),
  links: z.array(z.object({ label: z.string(), href: url })).max(5).optional(),
  align: align.default("center"),
});

export const ModuleSchema = z.discriminatedUnion("type", [
  HeaderModule,
  HeroModule,
  TextModule,
  ButtonModule,
  ImageModule,
  ColumnsModule,
  ProductGridModule,
  DividerModule,
  SpacerModule,
  SocialModule,
  FooterModule,
]);

export const BrandSchema = z.object({
  colors: z
    .object({
      background: hex.default("#F4F4F5"),
      surface: hex.default("#FFFFFF"),
      text: hex.default("#1F2328"),
      muted: hex.default("#5B6168"),
      primary: hex.default("#0B5FFF"),
      primary_text: hex.default("#FFFFFF"),
      secondary: hex.default("#1F2328"),
      secondary_text: hex.default("#FFFFFF"),
      link: hex.default("#0B5FFF"),
      border: hex.default("#E4E4E7"),
    })
    .default({}),
  dark: z
    .object({
      background: hex.default("#111315"),
      surface: hex.default("#1B1E21"),
      text: hex.default("#ECEDEE"),
      muted: hex.default("#A1A7AD"),
      link: hex.default("#7FB0FF"),
      border: hex.default("#2E3338"),
    })
    .default({})
    .describe("Colours applied in clients that honour prefers-color-scheme (Apple Mail, iOS, Outlook.com)."),
  fonts: z
    .object({
      heading: z.string().default("Arial, Helvetica, sans-serif"),
      body: z.string().default("Arial, Helvetica, sans-serif"),
      webfont_css_url: z
        .string()
        .url()
        .optional()
        .describe("Optional Google Fonts style CSS URL. Only Apple Mail, iOS and some Android clients load it; the stacks above are the real fallback."),
    })
    .default({}),
  radius: z.number().int().min(0).max(40).default(6),
  container_width: z.number().int().min(480).max(680).default(600),
  logo: ImageSchema.optional(),
});

export const LayoutSchema = z.object({
  meta: z.object({
    subject: z.string().min(1).max(150),
    preheader: z.string().max(150).optional().describe("Inbox preview text. Strongly recommended."),
    kind: z
      .enum(["marketing", "transactional"])
      .default("marketing")
      .describe("Marketing requires a functional unsubscribe and sender identification."),
    lang: z.string().default("en"),
    title: z.string().optional(),
  }),
  brand: BrandSchema.default({}),
  sections: z.array(ModuleSchema).min(1).max(40),
});

export type Layout = z.infer<typeof LayoutSchema>;
export type LayoutInput = z.input<typeof LayoutSchema>;
export type Brand = z.infer<typeof BrandSchema>;
export type Module = z.infer<typeof ModuleSchema>;
export type Image = z.infer<typeof ImageSchema>;
export type Button = z.infer<typeof ButtonSchema>;

export const DIALECTS = ["app", "handlebars", "sfmc", "braze", "klaviyo", "shopify"] as const;
export type Dialect = (typeof DIALECTS)[number];
