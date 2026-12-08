import { describe, expect, it } from "vitest";
import uplandSheet from "../clients/upland/fact-sheet.json" with { type: "json" };
import { FactSheetError, parseFactSheet } from "../src/facts/source.js";
import { webflowSource } from "../src/facts/webflow.js";
import { collections, fakeWebflow, itemId } from "./fake-webflow.js";

const clinic = "Upland Physio, Chiro & Massage";
const source = (webflow = fakeWebflow()) => webflowSource({ collections, token: "test-token", clinic, fetch: webflow.fetch });

describe("Webflow fact source", () => {
  it("reads the same sheet as the bundled JSON", async () => {
    const facts = await source().load();
    expect(facts).toEqual(parseFactSheet(uplandSheet));
  });

  it("asks for published items only, with the token", async () => {
    const webflow = fakeWebflow();
    await source(webflow).load();
    const itemRequests = webflow.requests.filter((r) => r.includes("/items"));
    expect(itemRequests.length).toBeGreaterThan(0);
    expect(itemRequests.every((r) => r.includes("/items/live?"))).toBe(true);
    expect(webflow.lastHeaders()?.get("authorization")).toBe("Bearer test-token");
  });

  it("follows the pages until it has every item", async () => {
    const webflow = fakeWebflow(undefined, 10);
    const facts = await source(webflow).load();
    expect(facts.collections.faq).toHaveLength(uplandSheet.collections.faq.length);
    const faqPages = webflow.requests.filter((r) => r.includes(collections.faq) && r.includes("/items/live"));
    expect(faqPages.length).toBe(Math.ceil(uplandSheet.collections.faq.length / 10));
  });

  it("turns an empty text field into null", async () => {
    const webflow = fakeWebflow();
    const price = webflow.items.clinicFacts.find((i) => i.fieldData.slug === "price-physio-first")!;
    price.fieldData["source-title"] = "";
    delete price.fieldData["source-url"];
    const facts = await source(webflow).load();
    const fact = facts.collections.clinicFacts.find((f) => f.slug === "price-physio-first")!;
    expect(fact.sourceTitle).toBeNull();
    expect(fact.sourceUrl).toBeNull();
  });

  it("orders concerns by their Number, as the site does", async () => {
    const webflow = fakeWebflow();
    webflow.items.concerns.reverse();
    const facts = await source(webflow).load();
    expect(facts.collections.concerns.map((c) => c.slug)).toEqual(uplandSheet.collections.concerns.map((c) => c.slug));
  });

  it("orders by Number as a person reads it: 9 before 10", async () => {
    const webflow = fakeWebflow();
    webflow.items.concerns.forEach((c, i) => (c.fieldData.number = String(i + 9)));
    webflow.items.concerns.reverse();
    const facts = await source(webflow).load();
    expect(facts.collections.concerns.map((c) => c.slug)).toEqual(uplandSheet.collections.concerns.map((c) => c.slug));
  });

  it("leaves out a link to an item that isn't published, and warns, instead of failing the sheet", async () => {
    const webflow = fakeWebflow();
    const concern = webflow.items.concerns[0]!;
    const whoTreats = concern.fieldData["who-treats"] as string[];
    const kept = [...whoTreats];
    whoTreats.push("draft-practitioner-id");
    const warnings: string[] = [];
    const facts = await webflowSource({ collections, token: "t", clinic, fetch: webflow.fetch, warn: (m) => warnings.push(m) }).load();
    const line = facts.collections.concerns.find((c) => c.slug === concern.fieldData.slug)!;
    expect(line.whoTreats).toHaveLength(kept.length);
    expect(warnings.join("\n")).toContain(`concerns ${String(concern.fieldData.slug)} → who-treats → draft-practitioner-id`);
  });

  it("treats a single link to an unpublished item as empty", async () => {
    const webflow = fakeWebflow();
    const maya = webflow.items.practitioners.find((i) => i.fieldData.slug === "maya-okafor")!;
    maya.fieldData["first-visit-price"] = itemId("clinicFacts", "not-published");
    const warnings: string[] = [];
    const facts = await webflowSource({ collections, token: "t", clinic, fetch: webflow.fetch, warn: (m) => warnings.push(m) }).load();
    expect(facts.collections.practitioners.find((p) => p.slug === "maya-okafor")!.firstVisitPrice).toBeNull();
    expect(warnings).toHaveLength(1);
  });

  it("rejects a sheet that fails the schema, like a practitioner without Languages", async () => {
    const webflow = fakeWebflow();
    webflow.items.practitioners[0]!.fieldData.languages = null;
    await expect(source(webflow).load()).rejects.toThrow(FactSheetError);
  });

  it("reports a failed request by its status, without the response body", async () => {
    const webflow = fakeWebflow();
    webflow.failWith(401);
    const error = await source(webflow).load().catch((e: Error) => e);
    expect(error).toBeInstanceOf(FactSheetError);
    expect(String(error)).toContain("401");
    expect(String(error)).not.toContain("nope");
  });
});
