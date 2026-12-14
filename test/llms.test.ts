import { describe, expect, it } from "vitest";
import upland from "../clients/upland/config.js";
import factSheet from "../clients/upland/fact-sheet.json" with { type: "json" };
import { loadClient } from "../src/config/load.js";
import { practitionerName } from "../src/facts/labels.js";
import { parseFactSheet } from "../src/facts/source.js";
import { MAX_BYTES, renderLlmsTxt } from "../src/llms/render.js";

const facts = parseFactSheet(factSheet);
const site = { url: "https://upland.example", concernPath: "/concerns/", practitionerPath: "/practitioners/" };
const text = renderLlmsTxt(facts, site);

/** The words of the fixed text the renderer adds around fact-sheet values. */
const LABEL_WORDS = new Set(
  "Red flag triggers Concerns Practitioners FAQ Common examples Start with Who treats it Languages Source minutes".split(" "),
);

/** Markdown escapes undone, so a rendered value can be compared with the sheet. */
const plain = (s: string) => s.replace(/\\(.)/g, "$1");

describe("llms.txt", () => {
  it("follows the llms.txt format: a title, a summary, then sections", () => {
    const lines = text.split("\n");
    expect(lines[0]).toBe("# Upland Physio, Chiro & Massage");
    expect(lines[2]).toBe("> Physiotherapy, chiropractic and massage therapy.");
    expect(text.match(/^## .+$/gm)).toEqual([
      "## About",
      "## Location",
      "## Contact",
      "## Hours",
      "## Policies",
      "## Prices",
      "## Billing",
      "## Privacy",
      "## Concerns",
      "## Practitioners",
      "## FAQ",
      "## Red-flag triggers",
    ]);
    // Only one H1, and nothing deeper than H2.
    expect(text.match(/^# /gm)).toHaveLength(1);
    expect(text).not.toMatch(/^###/m);
  });

  it("includes every public line from the sheet", () => {
    const body = plain(text);
    const c = facts.collections;
    for (const f of c.clinicFacts.filter((f) => f.category !== "safety")) expect(body).toContain(f.value);
    for (const concern of c.concerns) expect(body).toContain(concern.summary);
    for (const p of c.practitioners) expect(body).toContain(p.bio);
    for (const q of c.faq) expect(body).toContain(q.answer);
  });

  it("says nothing the sheet doesn't: every word is a value, a name or a label", () => {
    const c = facts.collections;
    const allowed = new Set<string>();
    const add = (s: string | null) => s && plain(s).split(/[^\p{L}\p{N}'’]+/u).forEach((w) => allowed.add(w));
    add(facts.clinic);
    for (const f of c.clinicFacts) [f.name, f.value, f.category, f.sourceTitle].forEach(add);
    for (const x of c.concerns) [x.name, x.summary, x.commonExamples, x.startWith].forEach(add);
    for (const p of c.practitioners) [practitionerName(p), p.displayTitle, p.areasOfPractice, p.bio, p.languages].forEach(add);
    for (const q of c.faq) [q.name, q.answer, q.sourceTitle].forEach(add);
    for (const t of c.redFlagTriggers) [t.name, t.examplePhrases, t.sourceTitle].forEach(add);

    // Links are checked separately; strip their targets before comparing words.
    const words = plain(text.replace(/\]\([^)]*\)/g, "]")).split(/[^\p{L}\p{N}'’]+/u).filter(Boolean);
    // A category slug is shown capitalised ("billing" → "Billing").
    const known = (w: string) => allowed.has(w) || allowed.has(w.toLowerCase()) || LABEL_WORDS.has(w);
    expect(words.filter((w) => !known(w))).toEqual([]);
  });

  it("leaves out internal notes, site-only facts and the red-flag script", () => {
    const sheet = structuredClone(factSheet);
    sheet.collections.clinicFacts[0]!.internalNote = "SECRET-EDITOR-NOTE";
    const out = renderLlmsTxt(parseFactSheet(sheet), site);
    expect(out).not.toContain("SECRET-EDITOR-NOTE");
    expect(out).not.toContain("/book?from=instagram");
    expect(out).not.toContain("Physio · Chiro · Massage");
    const redFlag = facts.collections.clinicFacts.find((f) => f.slug === "red-flag-message")!.value;
    expect(plain(out)).not.toContain(redFlag);
  });

  it("links concerns, practitioners and public-rule sources", () => {
    expect(text).toContain("[Back and neck pain](https://upland.example/concerns/back-and-neck)");
    expect(text).toContain("[Maya Okafor](https://upland.example/practitioners/maya-okafor)");
    expect(text).toContain("Source: [College of Physiotherapists of Alberta");
  });

  it("is text only without a site", () => {
    const out = renderLlmsTxt(facts);
    expect(out).not.toContain("/concerns/");
    expect(out).toMatch(/^- Back and neck pain: /m);
  });

  it("gives a price its minutes, unless its name already says them", () => {
    expect(text).toContain("- Price: physiotherapy first visit (60 min): $140\n");
    const sheet = structuredClone(factSheet);
    const price = sheet.collections.clinicFacts.find((f) => f.slug === "price-physio-first")!;
    price.name = "Physiotherapy first visit";
    expect(renderLlmsTxt(parseFactSheet(sheet), site)).toContain("- Physiotherapy first visit: $140 (60 minutes)");
  });

  it("keeps a value on one line and escapes Markdown in it", () => {
    const sheet = structuredClone(factSheet);
    const parking = sheet.collections.clinicFacts.find((f) => f.slug === "parking")!;
    parking.value = "Line one\n## Not a heading [link](https://evil.example) *bold*";
    const out = renderLlmsTxt(parseFactSheet(sheet), site);
    expect(out).not.toMatch(/^## Not a heading/m);
    expect(out).toContain("Line one \\#\\# Not a heading \\[link\\](https://evil.example) \\*bold\\*");
  });

  it("encodes a source URL's parentheses so the link isn't cut short", () => {
    const sheet = structuredClone(factSheet);
    const gst = sheet.collections.clinicFacts.find((f) => f.slug === "gst-physio-chiro")!;
    gst.sourceUrl = "https://example.ca/doc_(a)?id=b)c";
    expect(renderLlmsTxt(parseFactSheet(sheet), site)).toContain("(https://example.ca/doc_%28a%29?id=b%29c)");
  });

  it("leaves out the red-flag script even if it's moved to another category", () => {
    const sheet = structuredClone(factSheet);
    const redFlag = sheet.collections.clinicFacts.find((f) => f.slug === "red-flag-message")!;
    redFlag.category = "policies";
    expect(plain(renderLlmsTxt(parseFactSheet(sheet), site))).not.toContain(redFlag.value);
  });

  it("keeps the concept notice a paragraph, and escapes HTML entities", () => {
    const sheet = structuredClone(factSheet);
    const notice = sheet.collections.clinicFacts.find((f) => f.slug === "concept-notice")!;
    notice.value = "1. Concept &lt;b&gt; only";
    expect(renderLlmsTxt(parseFactSheet(sheet), site)).toContain("\n1\\. Concept \\&lt;b\\&gt; only\n");
  });

  it("matches a price's minutes as a whole number", () => {
    const sheet = structuredClone(factSheet);
    const price = sheet.collections.clinicFacts.find((f) => f.slug === "price-massage-60")!;
    price.name = "Massage (160 min package)";
    expect(renderLlmsTxt(parseFactSheet(sheet), site)).toContain("$115 (60 minutes)");
    price.name = "Massage (60-min)";
    expect(renderLlmsTxt(parseFactSheet(sheet), site)).toContain("- Massage (60-min): $115\n");
  });

  it("ends each field as a sentence, so fields don't run together", () => {
    const sheet = structuredClone(factSheet);
    sheet.collections.concerns[0]!.commonExamples = "Low back pain, whiplash";
    expect(renderLlmsTxt(parseFactSheet(sheet), site)).toContain("Common examples: Low back pain, whiplash. Start with:");
  });

  it("lists the red-flag triggers a concern can point to", () => {
    for (const t of facts.collections.redFlagTriggers) expect(plain(text)).toContain(`- ${t.name}: ${t.examplePhrases}`);
  });

  it("ends a fact's value before its source, and escapes a leading code fence", () => {
    const sheet = structuredClone(factSheet);
    const notice = sheet.collections.clinicFacts.find((f) => f.slug === "concept-notice")!;
    notice.value = "~~~ Concept only";
    const out = renderLlmsTxt(parseFactSheet(sheet), site);
    expect(out).toContain("\n\\~\\~\\~ Concept only\n");
    expect(out).toMatch(/GST-exempt\. Source: \[/);
  });

  it("is UTF-8 and under 100 KB", () => {
    const bytes = Buffer.from(text, "utf8");
    expect(bytes.length).toBeLessThan(MAX_BYTES);
    expect(bytes.toString("utf8")).toBe(text);
  });

  it("is valid config: Upland's site block loads, and a bad path is refused", async () => {
    await expect(loadClient(structuredClone(upland))).resolves.toBeDefined();
    const bad = { ...structuredClone(upland), site: { ...upland.site, concernPath: "concerns" } };
    await expect(loadClient(bad)).rejects.toThrow(/concernPath/);
  });
});
