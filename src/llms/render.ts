import { practitionerLabel, practitionerName } from "../facts/labels.js";
import type { PublicFactSheet } from "../facts/schema.js";

// Renders a client's llms.txt (https://llmstxt.org) from its public fact sheet
// (portfolio #75). Every sentence comes from a fact-sheet field: the only fixed
// text is headings and short labels, so the file can't claim more than the
// sheet does. Internal notes and site-only facts are already gone (toPublic).

/** Where the site's pages live, for links. Without it the file is text only. */
export interface SiteLinks {
  /** The site's origin, e.g. https://upland.webflow.io */
  url: string;
  /** e.g. "/concerns/", followed by the concern's slug. */
  concernPath: string;
  /** e.g. "/practitioners/", followed by the practitioner's slug. */
  practitionerPath: string;
}

/** Left out: the red-flag script is the assistant's wording, not a fact, whatever its category. */
const SKIPPED_CATEGORIES = new Set(["safety"]);
const SKIPPED_FACTS = new Set(["red-flag-message"]);

/** Facts that open the file instead of appearing in the list. */
const LEAD = ["services", "concept-notice"];

/** Webflow and llms.txt readers both expect UTF-8 well under this. */
export const MAX_BYTES = 100 * 1024;

/** One line of plain text: whitespace collapsed, Markdown characters and HTML entities escaped. */
function md(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\`*_~[\]<>#|]/g, (c) => `\\${c}`)
    .replace(/&(?=#?\w+;)/g, "\\&");
}

/** Text that starts a line: also escapes what would make it a list item, a rule or a heading underline. */
function block(value: string): string {
  return md(value)
    .replace(/^(\d+)([.)])/, "$1\\$2")
    .replace(/^([-+=])/, "\\$1");
}

/** Already-escaped text ended as a sentence, so two fields never run together. */
const end = (s: string) => (/[.?!:]$/.test(s) ? s : `${s}.`);

/** One field as a sentence. */
const sentence = (value: string) => end(md(value));

/** encodeURIComponent leaves ( and ) alone, but either can end a Markdown link. */
const URL_ESCAPES: Record<string, string> = { "(": "%28", ")": "%29", "<": "%3C", ">": "%3E" };

/** A URL safe inside Markdown's (…): the characters that would end it are encoded. */
function href(url: string): string {
  return url.replace(/[()<>\s]/g, (c) => URL_ESCAPES[c] ?? encodeURIComponent(c));
}

const link = (text: string, url: string) => `[${md(text)}](${href(url)})`;

/** "car-accidents" → "Car accidents". */
function label(slug: string): string {
  const words = slug.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function source(line: { kind: string; sourceTitle: string | null; sourceUrl: string | null }): string {
  if (line.kind !== "public-rule" || !line.sourceUrl) return "";
  return ` Source: ${link(line.sourceTitle ?? line.sourceUrl, line.sourceUrl)}.`;
}

/** Groups lines by category, keeping the sheet's order of first appearance. */
function byCategory<L extends { category: string }>(lines: L[]): [string, L[]][] {
  const groups = new Map<string, L[]>();
  for (const line of lines) {
    const group = groups.get(line.category) ?? [];
    group.push(line);
    groups.set(line.category, group);
  }
  return [...groups];
}

export function renderLlmsTxt(facts: PublicFactSheet, site?: SiteLinks): string {
  const c = facts.collections;
  const fact = (slug: string) => c.clinicFacts.find((f) => f.slug === slug)?.value;
  const page = (path: string, slug: string) => (site ? `${site.url}${path}${slug}` : null);
  const titled = (text: string, url: string | null) => (url ? link(text, url) : md(text));
  const out: string[] = [];

  out.push(`# ${md(facts.clinic)}`, "");
  const services = fact("services");
  if (services) out.push(`> ${block(services)}`, "");
  const notice = fact("concept-notice");
  if (notice) out.push(block(notice), "");

  // One section per clinic-fact category, in the sheet's order.
  const listed = c.clinicFacts.filter(
    (f) => !SKIPPED_CATEGORIES.has(f.category) && !SKIPPED_FACTS.has(f.slug) && !LEAD.includes(f.slug),
  );
  for (const [category, lines] of byCategory(listed)) {
    out.push(`## ${md(label(category))}`, "");
    for (const f of lines) {
      // A price's name usually says its length already ("… (60 min)", "60-min").
      const says = f.minutes !== null && new RegExp(`(?<!\\d)${f.minutes}\\s?-?min`, "i").test(f.name);
      const minutes = f.minutes === null || says ? "" : ` (${f.minutes} minutes)`;
      const cited = source(f);
      const value = `${md(f.value)}${minutes}`;
      out.push(`- ${md(f.name)}: ${cited ? end(value) : value}${cited}`);
    }
    out.push("");
  }

  const practitioners = new Map(c.practitioners.map((p) => [p.slug, p]));

  out.push("## Concerns", "");
  for (const concern of c.concerns) {
    const who = concern.whoTreats
      .map((slug) => practitioners.get(slug))
      .filter((p) => p !== undefined)
      .map((p) => practitionerLabel(p));
    out.push(
      `- ${titled(concern.name, page(site?.concernPath ?? "", concern.slug))}: ${sentence(concern.summary)}` +
        ` Common examples: ${sentence(concern.commonExamples)}` +
        ` Start with: ${sentence(concern.startWith)}` +
        ` Who treats it: ${md(who.join("; "))}.`,
    );
  }
  out.push("");

  out.push("## Practitioners", "");
  for (const p of c.practitioners) {
    out.push(
      `- ${titled(practitionerName(p), page(site?.practitionerPath ?? "", p.slug))}: ${sentence(p.displayTitle)}` +
        ` ${sentence(p.areasOfPractice)} ${sentence(p.bio)} Languages: ${sentence(p.languages)}`,
    );
  }
  out.push("");

  if (c.faq.length > 0) {
    out.push("## FAQ", "");
    for (const q of c.faq) out.push(`- ${md(q.name)} ${sentence(q.answer)}${source(q)}`);
    out.push("");
  }

  // Concerns can point here ("see the red-flag triggers"), so the file must carry them.
  out.push("## Red-flag triggers", "");
  for (const t of c.redFlagTriggers) out.push(`- ${md(t.name)}: ${sentence(t.examplePhrases)}${source(t)}`);
  out.push("");

  return out.join("\n");
}
