import { z } from "zod";
import { WebflowCollections } from "../facts/webflow.js";

const FactsSource = z.discriminatedUnion("kind", [
  // The sheet is imported into the client's config.ts, so it ships with the deploy.
  z.strictObject({ kind: z.literal("local-json"), data: z.unknown() }),
  // The client's Webflow CMS, read through the Data API (portfolio #82).
  z.strictObject({
    kind: z.literal("webflow"),
    collections: WebflowCollections,
    /** The environment variable holding the site's read-only CMS token. */
    tokenEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/, "Use an environment variable name like WEBFLOW_TOKEN"),
    /**
     * A bundled copy of the sheet, used until the CMS first loads and whenever
     * it can't be read or fails validation. It drifts from the CMS over time.
     */
    fallback: z.unknown(),
  }),
]);

const Effort = z.enum(["low", "medium", "high", "xhigh", "max"]);

const Model = z.discriminatedUnion("provider", [
  z.strictObject({ provider: z.literal("anthropic"), id: z.string().min(1), effort: Effort }),
  // Upland runs on OpenAI (chosen in portfolio #76). Needs OPENAI_API_KEY.
  // gpt-6.2-sol accepts every effort here, low to max (OpenAI's model page,
  // checked 2026-11-28); another OpenAI model may accept fewer.
  z.strictObject({ provider: z.literal("openai"), id: z.string().min(1), effort: Effort }),
]);

const text = z.string().trim().min(1);
/** Short UI text: one line. */
const line = (max: number) =>
  text.max(max).refine((s) => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(s), "Must be a single line");

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a hex colour like #1f6f5c");

/** A CSS font-family list. It goes into the widget's stylesheet, so nothing that could end a declaration. */
const fontFamily = text
  .max(200)
  .regex(/^[\w\s"',.-]+$/, 'Use a font list like "Figtree", system-ui, sans-serif');

/** An origin exactly as a browser sends it: scheme, host and port, no path or trailing slash. */
const origin = z.url({ protocol: /^https?$/ }).refine((value) => {
  try {
    return new URL(value).origin === value;
  } catch {
    return false;
  }
}, "Use an origin like https://upland.webflow.io, with no path or trailing slash");

/**
 * The widget's look. These mirror the site's Brand variables, so the widget
 * reads as part of the clinic's site (ADR 0004 in the portfolio).
 */
const Theme = z.strictObject({
  colours: z.strictObject({
    /** Page background. */
    ground: hex,
    /** Visitor messages and quiet panels (felt). */
    panel: hex,
    /** Dark surfaces: the send button, the launcher, the red-flag panel (charcoal). */
    field: hex,
    onField: hex,
    ink: hex,
    meta: hex,
    hairline: hex,
    /** Book buttons only. */
    accent: hex,
    onAccent: hex,
  }),
  fonts: z.strictObject({ display: fontFamily, body: fontFamily }),
  /** The display face's weight, e.g. 300 for Spectral Light. */
  displayWeight: z.number().int().min(100).max(900),
  /** Corner radius of controls and panels, in px. */
  radius: z.number().min(0).max(24),
});

const EmergencyLine = z.strictObject({
  /** e.g. "Call 911" */
  label: line(40),
  /** e.g. "Emergency" */
  detail: line(60),
  /** Digits only, for a tel: link. */
  tel: z.string().regex(/^\d{3,15}$/, "Digits only, like 911"),
});

const Widget = z.strictObject({
  /** Sites allowed to call the API from a browser, besides the API's own origin. */
  allowedOrigins: z.array(origin).min(1),
  /** The panel's heading, e.g. "Ask Upland". */
  title: line(40),
  /** The first assistant message. */
  intro: text.max(400),
  /** Questions shown under "Try asking" before the visitor types. */
  suggestions: z.array(line(80)).max(4),
  placeholder: line(60),
  launcherLabel: line(30),
  /** Starts the label under a fact answer, e.g. "From Upland's facts" (then " · Billing"). */
  sourceLabel: line(40),
  /**
   * Show the widget's own launcher button. "desktop" shows it only where the widget
   * is a docked panel (768px and wider), for a site with its own Ask button on phones.
   * false once the site has its own Ask button everywhere.
   */
  launcher: z.union([z.boolean(), z.literal("desktop")]),
  /** The call rows under the fixed red-flag message. The message itself comes from the fact sheet. */
  emergency: z.array(EmergencyLine).min(1).max(3),
  /** Set for a concept clinic, whose handoffs go to a demo inbox. Null for a real clinic. */
  concept: z.strictObject({ footer: line(60), sentNote: text.max(200) }).nullable(),
  theme: Theme,
});

/** A path prefix that a slug follows, like "/concerns/". */
const pathPrefix = z.string().regex(/^\/(?:[a-z0-9-]+\/)+$/, 'Use a path like "/concerns/", with slashes at both ends');

/** Where the client's site serves its pages, for the links in llms.txt (portfolio #75). */
const Site = z.strictObject({
  /** The site's origin. Changes when the client moves to its own domain. */
  url: origin,
  /** The CMS template path for a concern, e.g. "/concerns/". */
  concernPath: pathPrefix,
  /** The CMS template path for a practitioner, e.g. "/practitioners/". */
  practitionerPath: pathPrefix,
});

export const ClientConfigSchema = z.strictObject({
  /** Used in URLs and logs. */
  id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase words joined by hyphens"),
  name: z.string().trim().min(1),
  facts: FactsSource,
  /** The one inbox that receives handoffs. Never a practitioner's own address. */
  frontDeskInbox: z.email(),
  widget: Widget,
  model: Model,
  /** Optional: without it, llms.txt is text only. */
  site: Site.optional(),
});

export type ClientConfigInput = z.input<typeof ClientConfigSchema>;
export type ClientConfig = z.output<typeof ClientConfigSchema>;
export type ModelConfig = ClientConfig["model"];
export type WidgetSettings = ClientConfig["widget"];
