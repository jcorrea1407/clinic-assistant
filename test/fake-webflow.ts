import uplandSheet from "../clients/upland/fact-sheet.json" with { type: "json" };
import upland from "../clients/upland/config.js";

// A stand-in for Webflow's Data API, serving a fact sheet the way Webflow
// stores it: options as IDs, references as item IDs, dates as date-times,
// website-only fields alongside, and pages smaller than asked for.

type Sheet = typeof uplandSheet;
type Part = keyof Sheet["collections"];
type Line = Record<string, unknown>;

export const collections = (upland.facts as { collections: Record<Part, string> }).collections;

interface FieldSpec {
  slug: string;
  key: string;
  type: string;
}

const f = (key: string, slug: string, type = "PlainText"): FieldSpec => ({ key, slug, type });
const named = [f("name", "name"), f("slug", "slug")];
const sourced = [f("sourceTitle", "source-title"), f("sourceUrl", "source-url", "Link")];
const kind = f("kind", "kind", "Option");
const note = f("internalNote", "internal-note");

const SPECS: Record<Part, FieldSpec[]> = {
  clinicFacts: [
    ...named,
    f("category", "category", "Option"),
    f("value", "value"),
    f("minutes", "minutes", "Number"),
    kind,
    ...sourced,
    f("reviewBy", "review-by", "DateTime"),
    note,
  ],
  concerns: [
    ...named,
    f("summary", "summary"),
    f("commonExamples", "common-examples"),
    f("whoTreats", "who-treats", "MultiReference"),
    f("startWith", "start-with"),
    kind,
    note,
  ],
  practitioners: [
    ...named,
    f("honorific", "honorific"),
    f("profession", "profession", "Option"),
    f("displayTitle", "display-title"),
    f("areasOfPractice", "areas-of-practice"),
    f("bio", "bio"),
    f("concerns", "concerns", "MultiReference"),
    f("languages", "languages"),
    f("bookingUrl", "booking-link", "Link"),
    f("firstVisitPrice", "first-visit-price", "Reference"),
    f("portraitAlt", "portrait-alt-text"),
    kind,
    note,
  ],
  faq: [...named, f("category", "category", "Option"), f("answer", "answer"), kind, ...sourced, f("reviewBy", "review-by", "DateTime"), note],
  redFlagTriggers: [...named, f("examplePhrases", "example-phrases"), kind, ...sourced, note],
};

/** Which part a reference field points at. */
const TARGET: Record<string, Part> = {
  "who-treats": "practitioners",
  concerns: "concerns",
  "first-visit-price": "clinicFacts",
};

const optionId = (name: string) => `opt-${name}`;
export const itemId = (part: Part, slug: string) => `${part}:${slug}`;

export interface FakeWebflow {
  fetch: typeof fetch;
  /** Every URL requested, in order. */
  requests: string[];
  /** Headers of the last request. */
  lastHeaders: () => Headers | undefined;
  /** The Webflow items per part; edit them to change what the next load sees. */
  items: Record<Part, { id: string; fieldData: Record<string, unknown> }[]>;
  /** Make the next requests answer with this status instead. */
  failWith: (status: number | null) => void;
}

export function fakeWebflow(sheet: Sheet = structuredClone(uplandSheet), pageSize = 10): FakeWebflow {
  const requests: string[] = [];
  let headers: Headers | undefined;
  let failure: number | null = null;

  const parts = Object.keys(SPECS) as Part[];
  const items = {} as FakeWebflow["items"];
  const schemas = {} as Record<Part, unknown>;

  for (const part of parts) {
    const lines = sheet.collections[part] as Line[];
    const options = new Map<string, Set<string>>();
    items[part] = lines.map((line, i) => {
      const fieldData: Record<string, unknown> = {
        // Website-only fields the source must ignore.
        "panel-label": "Website only",
        order: i + 1,
        number: String(i + 1).padStart(2, "0"),
      };
      for (const { key, slug, type } of SPECS[part]) {
        const value = line[key];
        if (type === "Option" && typeof value === "string") {
          options.set(slug, (options.get(slug) ?? new Set()).add(value));
          fieldData[slug] = optionId(value);
        } else if (type === "MultiReference") {
          fieldData[slug] = (value as string[]).map((s) => itemId(TARGET[slug]!, s));
        } else if (type === "Reference") {
          fieldData[slug] = typeof value === "string" ? itemId(TARGET[slug]!, value) : null;
        } else if (type === "DateTime") {
          fieldData[slug] = typeof value === "string" ? `${value}T00:00:00.000Z` : null;
        } else {
          fieldData[slug] = value ?? null;
        }
      }
      return { id: itemId(part, line.slug as string), fieldData };
    });
    schemas[part] = {
      id: collections[part],
      fields: [
        ...SPECS[part].map(({ slug, type }) => ({
          slug,
          type,
          validations: options.has(slug) ? { options: [...options.get(slug)!].map((name) => ({ id: optionId(name), name })) } : null,
        })),
        { slug: "panel-label", type: "PlainText" },
        { slug: "order", type: "Number" },
        { slug: "number", type: "PlainText" },
      ],
    };
  }

  const partOf = (id: string) => parts.find((p) => collections[p] === id);

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    requests.push(url.toString());
    headers = new Headers(init?.headers);
    if (failure !== null) return Response.json({ message: "nope" }, { status: failure });

    const match = url.pathname.match(/^\/v2\/collections\/([0-9a-f]{24})(\/items\/live)?$/);
    const part = match && partOf(match[1]!);
    if (!part) return Response.json({ message: "Not found" }, { status: 404 });
    if (!match[2]) return Response.json(schemas[part]);

    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Math.min(Number(url.searchParams.get("limit") ?? 100), pageSize);
    const all = items[part];
    return Response.json({ items: all.slice(offset, offset + limit), pagination: { limit, offset, total: all.length } });
  };

  return {
    fetch: fakeFetch,
    requests,
    lastHeaders: () => headers,
    items,
    failWith: (status) => {
      failure = status;
    },
  };
}
