import { z } from "zod";

// The fact sheet mirrors the Webflow CMS collections (ADR 0001 in the portfolio).
// Every line is either a public rule (an Alberta rule with a primary source) or a
// clinic policy (the clinic's own choice).

const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase words joined by hyphens");
const text = z.string().trim().min(1);
const kind = z.enum(["public-rule", "clinic-policy"]);
const internalNote = z.string().nullable();
const reviewBy = z.iso.date().nullable();
const sourceTitle = z.string().min(1).nullable();
const sourceUrl = z.url({ protocol: /^https$/ }).nullable();

const sourced = {
  kind,
  sourceTitle,
  sourceUrl,
};

const ClinicFact = z.strictObject({
  name: text,
  slug,
  category: slug,
  value: text,
  /** How long the visit a price is for. Null for anything that isn't a visit price. */
  minutes: z.number().int().positive().nullable(),
  ...sourced,
  reviewBy,
  internalNote,
});

const Concern = z.strictObject({
  name: text,
  slug,
  summary: text,
  commonExamples: text,
  whoTreats: z.array(slug).min(1),
  startWith: text,
  kind,
  internalNote,
});

/**
 * A link the site renders as an href: an on-site path or an https URL. A path must
 * stay on the site once a browser resolves it, so "//host" and "/\host" (which
 * browsers read as another site) fail, and so does any whitespace or backslash.
 */
const SITE_ORIGIN = "https://site.invalid";
export function isSiteHref(value: string): boolean {
  if (/[\s\\]/.test(value)) return false;
  if (value.startsWith("/")) {
    try {
      return new URL(value, SITE_ORIGIN).origin === SITE_ORIGIN;
    } catch {
      return false;
    }
  }
  return z.url({ protocol: /^https$/ }).safeParse(value).success;
}

const Practitioner = z.strictObject({
  name: text,
  slug,
  honorific: z.string().min(1).nullable(),
  profession: z.enum(["physiotherapist", "chiropractor", "massage-therapist"]),
  displayTitle: text,
  areasOfPractice: text,
  bio: text,
  concerns: z.array(slug).min(1),
  languages: text,
  bookingUrl: z.string().refine(isSiteHref, 'Use an on-site path starting with "/" or an https URL'),
  /** The clinic fact with this practitioner's first-visit price, shown on Book rows. */
  firstVisitPrice: slug.nullable(),
  portraitAlt: text,
  kind,
  internalNote,
});

const Faq = z.strictObject({
  name: text,
  slug,
  category: slug,
  answer: text,
  ...sourced,
  reviewBy,
  internalNote,
});

const RedFlagTrigger = z.strictObject({
  name: text,
  slug,
  examplePhrases: text,
  ...sourced,
  internalNote,
});

const Collections = z.strictObject({
  clinicFacts: z.array(ClinicFact).min(1),
  concerns: z.array(Concern).min(1),
  practitioners: z.array(Practitioner).min(1),
  faq: z.array(Faq),
  redFlagTriggers: z.array(RedFlagTrigger).min(1),
});

/**
 * Clinic facts in this category are for the website only (the wordmark, footer
 * links, page text the assistant must not say). toPublic drops them, so the assistant never sees them: it never writes
 * URLs, and a concept clinic's stand-in links must not read as real accounts.
 */
export const SITE_ONLY = "site";

/** Clinic facts the code or the prompt reads by slug. None of them may be site-only. */
const ASSISTANT_READS = ["red-flag-message", "phone", "reply-time", "concept-notice"];

/** Longest short name and descriptor the wordmark lockup fits (ADR 0004 in the portfolio). */
const WORDMARK_LIMITS: Record<string, number> = { "short-name": 14, descriptor: 24 };

/**
 * Site-only facts a page prints as plain text, with the most characters each slot fits:
 * About's "Our story" note and the Privacy page's "Last updated" date (portfolio #137).
 * The caps count characters, not height: an editor can still write many short paragraphs,
 * so the About layout is the check on height. The story may hold paragraphs, split by
 * single blank lines; each line break counts as a character, and runs of more than one
 * blank line are rejected.
 */
const SITE_TEXT_LIMITS: Record<string, number> = { "story-note": 1500, "privacy-updated": 32 };

/** Social links the footer renders. With the wordmark and text facts, they must be site-only. */
const SITE_LINKS = ["instagram", "facebook"];
const MUST_BE_SITE_ONLY = [...Object.keys(WORDMARK_LIMITS), ...Object.keys(SITE_TEXT_LIMITS), ...SITE_LINKS];

/** A limit by slug. Own keys only, so a slug like "constructor" isn't read off Object's prototype. */
const limitFor = (limits: Record<string, number>, slug: string) => (Object.hasOwn(limits, slug) ? limits[slug] : undefined);

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** Visible characters, so an accent stored as two code points still counts once. */
const visibleLength = (value: string) => [...graphemes.segment(value.normalize("NFC"))].length;

export const FactSheetSchema = z
  .strictObject({
    meta: z.looseObject({ clinic: text }),
    collections: Collections,
  })
  .superRefine((sheet, ctx) => {
    const { collections } = sheet;

    // The chat endpoint prints these itself, so every sheet must have them.
    for (const required of ["red-flag-message", "phone"]) {
      if (!collections.clinicFacts.some((f) => f.slug === required)) {
        ctx.addIssue({
          code: "custom",
          path: ["collections", "clinicFacts"],
          message: `Missing the required clinic fact "${required}"`,
        });
      }
    }

    collections.clinicFacts.forEach((fact, i) => {
      // toPublic drops site-only facts, so anything the assistant reads must stay visible.
      if (fact.category === SITE_ONLY && ASSISTANT_READS.includes(fact.slug)) {
        ctx.addIssue({
          code: "custom",
          path: ["collections", "clinicFacts", i, "category"],
          message: `"${fact.slug}" can't be in the "${SITE_ONLY}" category: the assistant needs it`,
        });
      }

      // The schema, not the data, keeps these away from the assistant.
      if (MUST_BE_SITE_ONLY.includes(fact.slug) && fact.category !== SITE_ONLY) {
        ctx.addIssue({
          code: "custom",
          path: ["collections", "clinicFacts", i, "category"],
          message: `"${fact.slug}" must be in the "${SITE_ONLY}" category, so the assistant never sees it`,
        });
      }

      // The wordmark slot has a fixed width, so the short name and descriptor have caps.
      // The descriptor is set in capitals, which can lengthen it (ß becomes SS).
      const max = limitFor(WORDMARK_LIMITS, fact.slug);
      if (max !== undefined) {
        const length = visibleLength(fact.slug === "descriptor" ? fact.value.toLocaleUpperCase() : fact.value);
        if (length > max) {
          ctx.addIssue({
            code: "custom",
            path: ["collections", "clinicFacts", i, "value"],
            message: `"${fact.slug}" is ${length} characters; the wordmark fits ${max} at most`,
          });
        }
      }

      // A site-only text fact fills a slot on its page, so it has a cap too.
      const textMax = limitFor(SITE_TEXT_LIMITS, fact.slug);
      if (textMax !== undefined) {
        const length = visibleLength(fact.value);
        if (length > textMax) {
          ctx.addIssue({
            code: "custom",
            path: ["collections", "clinicFacts", i, "value"],
            message: `"${fact.slug}" is ${length} characters; the page fits ${textMax} at most`,
          });
        }
        // A lone CR is a line break too once the page shows the text with pre-line.
        if (/\n\s*\n\s*\n/.test(fact.value.replace(/\r\n?/g, "\n"))) {
          ctx.addIssue({
            code: "custom",
            path: ["collections", "clinicFacts", i, "value"],
            message: `"${fact.slug}" has more than one blank line in a row; use one blank line between paragraphs`,
          });
        }
      }

      // Every other site-only fact is a footer link, rendered as an href.
      if (fact.category === SITE_ONLY && max === undefined && textMax === undefined && !isSiteHref(fact.value)) {
        ctx.addIssue({
          code: "custom",
          path: ["collections", "clinicFacts", i, "value"],
          message: `"${fact.slug}" must be an on-site path starting with "/" or an https URL`,
        });
      }
    });

    // A public rule must say where it comes from. Concerns and practitioners have
    // no source fields, so they can only be clinic policy.
    for (const [name, lines] of Object.entries(collections)) {
      lines.forEach((line, i) => {
        if (line.kind !== "public-rule") return;
        if (!("sourceUrl" in line) || !line.sourceUrl) {
          ctx.addIssue({
            code: "custom",
            path: ["collections", name, i, "sourceUrl"],
            message: `"${line.slug}" is a public-rule, so it needs a sourceUrl`,
          });
        }
      });
    }

    for (const [name, lines] of Object.entries(collections)) {
      const seen = new Set<string>();
      lines.forEach((line, i) => {
        if (seen.has(line.slug)) {
          ctx.addIssue({
            code: "custom",
            path: ["collections", name, i, "slug"],
            message: `Duplicate slug "${line.slug}" in ${name}`,
          });
        }
        seen.add(line.slug);
      });
    }

    // Concerns and practitioners point at each other. Both directions must agree,
    // or the assistant would route a concern to someone who doesn't list it.
    const practitioners = new Map(collections.practitioners.map((p) => [p.slug, p]));
    const concerns = new Map(collections.concerns.map((c) => [c.slug, c]));

    collections.concerns.forEach((concern, i) => {
      concern.whoTreats.forEach((who, j) => {
        const practitioner = practitioners.get(who);
        if (!practitioner) {
          ctx.addIssue({
            code: "custom",
            path: ["collections", "concerns", i, "whoTreats", j],
            message: `"${concern.slug}" lists unknown practitioner "${who}"`,
          });
        } else if (!practitioner.concerns.includes(concern.slug)) {
          ctx.addIssue({
            code: "custom",
            path: ["collections", "concerns", i, "whoTreats", j],
            message: `"${concern.slug}" lists "${who}", but "${who}" doesn't list "${concern.slug}"`,
          });
        }
      });
    });

    collections.practitioners.forEach((practitioner, i) => {
      practitioner.concerns.forEach((slug, j) => {
        const concern = concerns.get(slug);
        if (!concern) {
          ctx.addIssue({
            code: "custom",
            path: ["collections", "practitioners", i, "concerns", j],
            message: `"${practitioner.slug}" lists unknown concern "${slug}"`,
          });
        } else if (!concern.whoTreats.includes(practitioner.slug)) {
          ctx.addIssue({
            code: "custom",
            path: ["collections", "practitioners", i, "concerns", j],
            message: `"${practitioner.slug}" lists "${slug}", but "${slug}" doesn't list "${practitioner.slug}"`,
          });
        }
      });

      // The Book row prints the price and its minutes, so the fact must have both
      // and must reach the assistant.
      const priceSlug = practitioner.firstVisitPrice;
      if (priceSlug === null) return;
      const price = collections.clinicFacts.find((f) => f.slug === priceSlug);
      if (!price || price.category === SITE_ONLY || price.minutes === null) {
        ctx.addIssue({
          code: "custom",
          path: ["collections", "practitioners", i, "firstVisitPrice"],
          message: `"${practitioner.slug}" points at "${priceSlug}", which must be a clinic fact with minutes, outside the "${SITE_ONLY}" category`,
        });
      }
    });
  });

export type FactSheet = z.infer<typeof FactSheetSchema>;
type Collections = FactSheet["collections"];

type WithoutNote<T> = { [K in keyof T]: Omit<T[K] extends (infer L)[] ? L : never, "internalNote">[] };

/** What the assistant is allowed to see: every line minus its editor-only note, and no site-only clinic facts. */
export interface PublicFactSheet {
  clinic: string;
  collections: WithoutNote<Collections>;
}

export function toPublic(sheet: FactSheet): PublicFactSheet {
  const strip = <L extends { internalNote: string | null }>(lines: L[]): Omit<L, "internalNote">[] =>
    lines.map(({ internalNote: _note, ...line }) => line);

  const c = sheet.collections;
  return {
    clinic: sheet.meta.clinic,
    collections: {
      clinicFacts: strip(c.clinicFacts.filter((f) => f.category !== SITE_ONLY)),
      concerns: strip(c.concerns),
      practitioners: strip(c.practitioners),
      faq: strip(c.faq),
      redFlagTriggers: strip(c.redFlagTriggers),
    },
  };
}
