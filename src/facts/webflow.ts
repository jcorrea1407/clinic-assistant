import { z } from "zod";
import { FactSheetError, parseFactSheet, type FactSource } from "./source.js";

// Reads a client's fact sheet from the Webflow CMS (ADR 0001 in the portfolio):
// the five collections' published items, mapped onto the same shape as the
// bundled JSON and checked by the same schema. Only published items count, so
// the assistant says what the live site says (portfolio #82).

const API = "https://api.webflow.com/v2";
/** Webflow's largest page of items. */
const PAGE = 100;
const TIMEOUT_MS = 5_000;

const collectionId = z.string().regex(/^[0-9a-f]{24}$/, "Use a Webflow collection ID (24 hex characters)");

/** The Webflow collection that holds each part of the fact sheet. */
export const WebflowCollections = z.strictObject({
  clinicFacts: collectionId,
  concerns: collectionId,
  practitioners: collectionId,
  faq: collectionId,
  redFlagTriggers: collectionId,
});
export type WebflowCollections = z.infer<typeof WebflowCollections>;
type Part = keyof WebflowCollections;

/**
 * Fact-sheet field ← Webflow field slug, per collection. Webflow fields not
 * listed here are for the website only (Short label, Panel order, Days, Book
 * label and the like), so the assistant never sees them.
 */
const FIELDS: Record<Part, Record<string, string>> = {
  clinicFacts: {
    name: "name",
    slug: "slug",
    category: "category",
    value: "value",
    minutes: "minutes",
    kind: "kind",
    sourceTitle: "source-title",
    sourceUrl: "source-url",
    reviewBy: "review-by",
    internalNote: "internal-note",
  },
  concerns: {
    name: "name",
    slug: "slug",
    summary: "summary",
    commonExamples: "common-examples",
    whoTreats: "who-treats",
    startWith: "start-with",
    kind: "kind",
    internalNote: "internal-note",
  },
  practitioners: {
    name: "name",
    slug: "slug",
    honorific: "honorific",
    profession: "profession",
    displayTitle: "display-title",
    areasOfPractice: "areas-of-practice",
    bio: "bio",
    concerns: "concerns",
    languages: "languages",
    bookingUrl: "booking-link",
    firstVisitPrice: "first-visit-price",
    portraitAlt: "portrait-alt-text",
    kind: "kind",
    internalNote: "internal-note",
  },
  faq: {
    name: "name",
    slug: "slug",
    category: "category",
    answer: "answer",
    kind: "kind",
    sourceTitle: "source-title",
    sourceUrl: "source-url",
    reviewBy: "review-by",
    internalNote: "internal-note",
  },
  redFlagTriggers: {
    name: "name",
    slug: "slug",
    examplePhrases: "example-phrases",
    kind: "kind",
    sourceTitle: "source-title",
    sourceUrl: "source-url",
    internalNote: "internal-note",
  },
};

/** Webflow-only fields that set the order lines appear in, so the prompt reads like the site. */
const ORDER_BY: Partial<Record<Part, string>> = { concerns: "number", practitioners: "order" };

const Schema = z.object({
  fields: z.array(
    z.object({
      slug: z.string(),
      type: z.string(),
      validations: z
        .object({ options: z.array(z.object({ id: z.string(), name: z.string() })).optional() })
        .nullish(),
    }),
  ),
});
type Field = z.infer<typeof Schema>["fields"][number];

const Item = z.object({ id: z.string(), fieldData: z.record(z.string(), z.unknown()) });
type Item = z.infer<typeof Item>;
const ItemPage = z.object({ items: z.array(Item), pagination: z.object({ total: z.number() }) });

export interface WebflowSourceOptions {
  collections: WebflowCollections;
  /** A site API token with CMS read access. */
  token: string;
  /** The clinic's name, which the bundled sheet keeps in `meta`. */
  clinic: string;
  fetch?: typeof fetch;
  /** Told about links to items that aren't published, which are left out. */
  warn?: (message: string) => void;
}

export function webflowSource({
  collections,
  token,
  clinic,
  fetch = globalThis.fetch,
  warn = console.warn,
}: WebflowSourceOptions): FactSource {
  async function get<T>(path: string, shape: z.ZodType<T>): Promise<T> {
    const response = await fetch(`${API}${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      // Unread, so the connection is freed. The status only: an error body could echo the request.
      await response.body?.cancel().catch(() => {});
      throw new FactSheetError(`Webflow answered ${response.status} for ${path}`);
    }
    const parsed = shape.safeParse(await response.json());
    if (!parsed.success) throw new FactSheetError(`Webflow sent an unexpected shape for ${path}`);
    return parsed.data;
  }

  async function publishedItems(id: string): Promise<Item[]> {
    const items: Item[] = [];
    for (;;) {
      const page = await get(`/collections/${id}/items/live?limit=${PAGE}&offset=${items.length}`, ItemPage);
      items.push(...page.items);
      if (page.items.length === 0 || items.length >= page.pagination.total) return items;
    }
  }

  return {
    async load() {
      const parts = Object.keys(FIELDS) as Part[];
      const read = await Promise.all(
        parts.map(async (part) => {
          const id = collections[part];
          const [schema, items] = await Promise.all([get(`/collections/${id}`, Schema), publishedItems(id)]);
          return { part, fields: schema.fields, items };
        }),
      );

      // References arrive as item IDs; the fact sheet links lines by slug.
      const slugOf = new Map<string, string>();
      for (const { items } of read) {
        for (const item of items) {
          if (typeof item.fieldData.slug === "string") slugOf.set(item.id, item.fieldData.slug);
        }
      }

      const sheet: Record<string, unknown[]> = {};
      const unpublished: string[] = [];
      for (const { part, fields, items } of read) {
        const order = ORDER_BY[part];
        const sorted = order ? [...items].sort((a, b) => compare(a.fieldData[order], b.fieldData[order])) : items;
        sheet[part] = sorted.map((item) =>
          toLine(item, FIELDS[part], fields, slugOf, (webflowSlug, id) =>
            unpublished.push(`${part} ${String(item.fieldData.slug)} → ${webflowSlug} → ${String(id)}`),
          ),
        );
      }
      if (unpublished.length > 0) {
        warn(`Left out links to items that aren't published (draft or archived):\n${unpublished.join("\n")}`);
      }

      return parseFactSheet({ meta: { clinic }, collections: sheet });
    },
  };
}

type Unresolved = (webflowSlug: string, id: unknown) => void;

function toLine(
  item: Item,
  mapping: Record<string, string>,
  fields: Field[],
  slugOf: Map<string, string>,
  unresolved: Unresolved,
): Record<string, unknown> {
  const line: Record<string, unknown> = {};
  for (const [key, webflowSlug] of Object.entries(mapping)) {
    const field = fields.find((f) => f.slug === webflowSlug);
    line[key] = convert(item.fieldData[webflowSlug], field, slugOf, (id) => unresolved(webflowSlug, id));
  }
  return line;
}

/**
 * One Webflow value as the fact sheet stores it. Empty becomes null, an option
 * becomes its name, a reference becomes the item's slug and a date-time keeps
 * only its date. A link to an item that isn't published is left out, as the
 * live site leaves it out, so one draft never stops every other edit loading.
 * If the link was required, the schema then names the line.
 */
function convert(
  value: unknown,
  field: Field | undefined,
  slugOf: Map<string, string>,
  unresolved: (id: unknown) => void,
): unknown {
  const type = field?.type;
  const slug = (id: unknown) => {
    const found = typeof id === "string" ? slugOf.get(id) : undefined;
    if (found === undefined) unresolved(id);
    return found;
  };
  if (type === "MultiReference") {
    return Array.isArray(value) ? value.map(slug).filter((s) => s !== undefined) : [];
  }
  if (value === undefined || value === null || value === "") return null;
  switch (type) {
    case "Option":
      return field?.validations?.options?.find((o) => o.id === value)?.name ?? value;
    case "Reference":
      return slug(value) ?? null;
    case "DateTime":
      return typeof value === "string" ? value.slice(0, 10) : value;
    default:
      return value;
  }
}

/** Missing values sort last; "9" sorts before "10". */
function compare(a: unknown, b: unknown): number {
  if (a == null) return b == null ? 0 : 1;
  if (b == null) return -1;
  return String(a).localeCompare(String(b), "en", { numeric: true });
}
