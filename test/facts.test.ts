import { describe, expect, it } from "vitest";
import uplandSheet from "../clients/upland/fact-sheet.json" with { type: "json" };
import { FactSheetError, parseFactSheet } from "../src/facts/source.js";

const sheet = () => structuredClone(uplandSheet) as typeof uplandSheet;

describe("fact sheet validation", () => {
  it("accepts Upland's sheet", () => {
    expect(() => parseFactSheet(sheet())).not.toThrow();
  });

  it("rejects a public-rule line without a sourceUrl", () => {
    const s = sheet();
    const rule = s.collections.faq.find((f) => f.kind === "public-rule")!;
    rule.sourceUrl = null;
    expect(() => parseFactSheet(s)).toThrow(FactSheetError);
    expect(() => parseFactSheet(s)).toThrow(`"${rule.slug}" is a public-rule, so it needs a sourceUrl`);
  });

  it("rejects a concern marked public-rule, since concerns carry no source", () => {
    const s = sheet();
    s.collections.concerns[0]!.kind = "public-rule";
    expect(() => parseFactSheet(s)).toThrow("needs a sourceUrl");
  });

  it("rejects a non-https source", () => {
    const s = sheet();
    s.collections.faq.find((f) => f.sourceUrl)!.sourceUrl = "http://example.com/rule";
    expect(() => parseFactSheet(s)).toThrow(FactSheetError);
  });

  it("rejects a concern routed to a practitioner who doesn't exist", () => {
    const s = sheet();
    s.collections.concerns[0]!.whoTreats.push("nobody");
    expect(() => parseFactSheet(s)).toThrow('lists unknown practitioner "nobody"');
  });

  it("rejects a practitioner and concern that disagree", () => {
    const s = sheet();
    const maya = s.collections.practitioners.find((p) => p.slug === "maya-okafor")!;
    maya.concerns.push("back-and-neck");
    expect(() => parseFactSheet(s)).toThrow(`"back-and-neck" doesn't list "maya-okafor"`);
  });

  it("rejects duplicate slugs in a collection", () => {
    const s = sheet();
    s.collections.faq.push(structuredClone(s.collections.faq[0]!));
    expect(() => parseFactSheet(s)).toThrow("Duplicate slug");
  });

  it("rejects unknown fields, so a typo can't slip through", () => {
    const s = sheet();
    (s.collections.clinicFacts[0] as Record<string, unknown>).vaule = "typo";
    expect(() => parseFactSheet(s)).toThrow(FactSheetError);
  });
});

describe("parseFactSheet", () => {
  it("strips every internalNote before the facts leave the loader", async () => {
    const raw = sheet();
    expect(JSON.stringify(raw)).toContain("internalNote");

    const facts = parseFactSheet(raw);
    const json = JSON.stringify(facts);
    expect(json).not.toContain("internalNote");
    // A note's text must not survive under another key either.
    expect(json).not.toContain("Practitioner review needed");
  });

  it("keeps the facts themselves", async () => {
    const facts = parseFactSheet(sheet());
    expect(facts.clinic).toBe("Upland Physio, Chiro & Massage");
    expect(facts.collections.practitioners).toHaveLength(5);
    expect(facts.collections.redFlagTriggers.map((t) => t.slug)).toContain("chest-pain");
  });

  it("drops site-only clinic facts, so the assistant never sees them", async () => {
    const raw = sheet();
    const siteSlugs = raw.collections.clinicFacts.filter((f) => f.category === "site").map((f) => f.slug);
    expect(siteSlugs).toEqual(
      expect.arrayContaining(["short-name", "descriptor", "instagram", "facebook", "story-note", "privacy-updated"]),
    );

    const facts = parseFactSheet(raw);
    const slugs = facts.collections.clinicFacts.map((f) => f.slug);
    for (const slug of siteSlugs) expect(slugs).not.toContain(slug);
    expect(JSON.stringify(facts)).not.toContain("?from=");
    // Search for the sheet's own story, so the check keeps working when the story changes.
    const story = raw.collections.clinicFacts.find((f: { slug: string }) => f.slug === "story-note")!.value;
    expect(story.length).toBeGreaterThan(40);
    expect(JSON.stringify(facts)).not.toContain(JSON.stringify(story.slice(0, 40)).slice(1, -1));
    expect(slugs).toContain("clinic-name");
  });
});

describe("site-only clinic facts", () => {
  it("rejects a required fact moved to the site category", () => {
    const s = sheet();
    s.collections.clinicFacts.find((f) => f.slug === "phone")!.category = "site";
    expect(() => parseFactSheet(s)).toThrow(`"phone" can't be in the "site" category`);
  });

  it("rejects a short name longer than the wordmark fits", () => {
    const s = sheet();
    s.collections.clinicFacts.find((f) => f.slug === "short-name")!.value = "Crowfoot Physiotherapy";
    expect(() => parseFactSheet(s)).toThrow('"short-name" is 22 characters; the wordmark fits 14 at most');
  });

  it("rejects a descriptor longer than the wordmark fits", () => {
    const s = sheet();
    s.collections.clinicFacts.find((f) => f.slug === "descriptor")!.value = "Physiotherapy · Chiropractic";
    expect(() => parseFactSheet(s)).toThrow('"descriptor" is 28 characters');
  });

  it("rejects other facts the assistant reads moved to the site category", () => {
    for (const slug of ["concept-notice", "reply-time"]) {
      const s = sheet();
      s.collections.clinicFacts.find((f) => f.slug === slug)!.category = "site";
      expect(() => parseFactSheet(s)).toThrow(`"${slug}" can't be in the "site" category`);
    }
  });

  it("counts an accent stored as two code points once", () => {
    const s = sheet();
    // "Clinique Médic": 14 visible characters, 15 code points (é is e + a combining accent).
    s.collections.clinicFacts.find((f) => f.slug === "short-name")!.value = "Clinique Médic";
    expect(() => parseFactSheet(s)).not.toThrow();
  });

  it("accepts an on-site path or an https URL for a social link", () => {
    const s = sheet();
    s.collections.clinicFacts.find((f) => f.slug === "facebook")!.value = "https://www.facebook.com/example";
    expect(() => parseFactSheet(s)).not.toThrow();
  });

  it("rejects a social link that isn't a path or an https URL", () => {
    for (const bad of ["@uplandphysio", "javascript:alert(1)", "http://instagram.com/x", "//evil.example", "/\\evil.example", "/\t/evil.example", "/book?from=x y"]) {
      const s = sheet();
      s.collections.clinicFacts.find((f) => f.slug === "instagram")!.value = bad;
      expect(() => parseFactSheet(s)).toThrow('"instagram" must be an on-site path starting with "/" or an https URL');
    }
  });

  it("rejects a wordmark fact or social link outside the site category", () => {
    for (const slug of ["short-name", "descriptor", "instagram", "facebook"]) {
      const s = sheet();
      s.collections.clinicFacts.find((f) => f.slug === slug)!.category = "contact";
      expect(() => parseFactSheet(s)).toThrow(`"${slug}" must be in the "site" category`);
    }
  });

  it("checks any other site-only fact as a link", () => {
    const s = sheet();
    s.collections.clinicFacts.push({ ...s.collections.clinicFacts.find((f) => f.slug === "instagram")!, slug: "tiktok", name: "TikTok", value: "javascript:alert(1)" });
    expect(() => parseFactSheet(s)).toThrow('"tiktok" must be an on-site path starting with "/" or an https URL');
  });

  it("checks a site-only slug named like an object property as a link", () => {
    const s = sheet();
    s.collections.clinicFacts.push({ ...s.collections.clinicFacts.find((f) => f.slug === "instagram")!, slug: "constructor", name: "Odd", value: "hello" });
    expect(() => parseFactSheet(s)).toThrow('"constructor" must be an on-site path starting with "/" or an https URL');
  });

  it("measures the descriptor in capitals", () => {
    const s = sheet();
    // 24 characters as typed; "ß" becomes "SS" in capitals, so 25 on screen.
    s.collections.clinicFacts.find((f) => f.slug === "descriptor")!.value = "Fußpflege · Physio · Chi";
    expect(() => parseFactSheet(s)).toThrow('"descriptor" is 25 characters');
  });

  it("rejects a booking URL that leaves the site or isn't https", () => {
    for (const bad of ["javascript:alert(1)", "//evil.example", "/\\evil.example", "http://book.example/x"]) {
      const s = sheet();
      s.collections.practitioners[0]!.bookingUrl = bad;
      expect(() => parseFactSheet(s)).toThrow('Use an on-site path starting with "/" or an https URL');
    }
  });

  it("rejects a first-visit price that isn't a visible clinic fact with minutes", () => {
    const cases: [string, (s: ReturnType<typeof sheet>) => void][] = [
      ["no-such-fact", () => {}],
      ["phone", () => {}],
      ["price-chiro-first", (s) => (s.collections.clinicFacts.find((f) => f.slug === "price-chiro-first")!.category = "site")],
    ];
    for (const [slug, change] of cases) {
      const s = sheet();
      change(s);
      s.collections.practitioners[0]!.firstVisitPrice = slug;
      expect(() => parseFactSheet(s)).toThrow(`points at "${slug}", which must be a clinic fact with minutes`);
    }
  });

  it("allows a practitioner without a first-visit price", () => {
    const s = sheet();
    (s.collections.practitioners[0] as { firstVisitPrice: string | null }).firstVisitPrice = null;
    expect(() => parseFactSheet(s)).not.toThrow();
  });

  it("accepts plain text, not a link, in the site-only text facts", () => {
    const s = sheet();
    s.collections.clinicFacts.find((f) => f.slug === "story-note")!.value = "Founded in 2019 by two physiotherapists who grew up nearby.";
    s.collections.clinicFacts.find((f) => f.slug === "privacy-updated")!.value = "14 December 2026";
    expect(() => parseFactSheet(s)).not.toThrow();
  });

  it("accepts a story in paragraphs and counts the line breaks", () => {
    const s = sheet();
    s.collections.clinicFacts.find((f) => f.slug === "story-note")!.value = "First paragraph.\n\nSecond paragraph.";
    expect(() => parseFactSheet(s)).not.toThrow();

    const over = sheet();
    over.collections.clinicFacts.find((f) => f.slug === "story-note")!.value = "a".repeat(749) + "\n\n" + "a".repeat(750);
    expect(() => parseFactSheet(over)).toThrow('"story-note" is 1501 characters; the page fits 1500 at most');
  });

  it("rejects more than one blank line in a row in a site-only text fact", () => {
    for (const gap of ["\n\n\n", "\n \n\n", "\r\n\r\n\r\n", "\r\r\r"]) {
      const s = sheet();
      s.collections.clinicFacts.find((f) => f.slug === "story-note")!.value = `First paragraph.${gap}Second paragraph.`;
      expect(() => parseFactSheet(s)).toThrow('"story-note" has more than one blank line in a row');
    }
  });

  it("rejects site-only text longer than its slot fits", () => {
    const cases: [string, number][] = [
      ["story-note", 1500],
      ["privacy-updated", 32],
    ];
    for (const [slug, max] of cases) {
      const s = sheet();
      s.collections.clinicFacts.find((f) => f.slug === slug)!.value = "a".repeat(max + 1);
      expect(() => parseFactSheet(s)).toThrow(`"${slug}" is ${max + 1} characters; the page fits ${max} at most`);

      const atLimit = sheet();
      atLimit.collections.clinicFacts.find((f) => f.slug === slug)!.value = "a".repeat(max);
      expect(() => parseFactSheet(atLimit)).not.toThrow();
    }
  });

  it("rejects a site-only text fact outside the site category", () => {
    for (const slug of ["story-note", "privacy-updated"]) {
      const s = sheet();
      s.collections.clinicFacts.find((f) => f.slug === slug)!.category = "about";
      expect(() => parseFactSheet(s)).toThrow(`"${slug}" must be in the "site" category`);
    }
  });

  it("accepts names at the limit", () => {
    const s = sheet();
    s.collections.clinicFacts.find((f) => f.slug === "short-name")!.value = "A".repeat(14);
    s.collections.clinicFacts.find((f) => f.slug === "descriptor")!.value = "B".repeat(24);
    expect(() => parseFactSheet(s)).not.toThrow();
  });
});
