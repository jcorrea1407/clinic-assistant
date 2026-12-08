import { describe, expect, it } from "vitest";
import uplandSheet from "../clients/upland/fact-sheet.json" with { type: "json" };
import { liveFacts } from "../src/facts/live.js";
import type { PublicFactSheet } from "../src/facts/schema.js";
import { parseFactSheet, type FactSource } from "../src/facts/source.js";

const bundled = parseFactSheet(uplandSheet);
const fromCms = (clinic = "From the CMS"): PublicFactSheet => ({ ...structuredClone(bundled), clinic });
const TTL = 1_000;

/** A source whose loads succeed or fail on command, counting the calls. */
function scriptedSource(results: (PublicFactSheet | Error)[]) {
  let calls = 0;
  const source: FactSource = {
    async load() {
      const result = results[Math.min(calls++, results.length - 1)]!;
      if (result instanceof Error) throw result;
      return result;
    },
  };
  return { source, calls: () => calls };
}

function setup(source: FactSource | null) {
  let time = 0;
  const warnings: string[] = [];
  const background: Promise<unknown>[] = [];
  const live = liveFacts({
    source,
    bundled,
    ttlMs: TTL,
    label: "upland",
    waitUntil: (p) => background.push(p),
    now: () => time,
    warn: (m) => warnings.push(m),
  });
  /** Lets background reloads finish. */
  const settle = () => Promise.all(background);
  return { live, warnings, background, settle, advance: (ms: number) => (time += ms) };
}

describe("live facts", () => {
  it("uses the bundled sheet when there's no live source", async () => {
    const { live } = setup(null);
    expect(await live.current()).toEqual({ facts: bundled, from: "bundled", lastLoadFailed: false });
  });

  it("waits for the first load, then reuses it until the window ends", async () => {
    const cms = fromCms();
    const { source, calls } = scriptedSource([cms]);
    const { live, advance } = setup(source);

    expect(await live.current()).toEqual({ facts: cms, from: "webflow", lastLoadFailed: false });
    advance(TTL - 1);
    await live.current();
    expect(calls()).toBe(1);

    advance(1);
    await live.current();
    expect(calls()).toBe(2);
  });

  it("answers from the expired copy while a reload runs in the background", async () => {
    const first = fromCms("First");
    const second = fromCms("Second");
    const { source } = scriptedSource([first, second]);
    const { live, background, settle, advance } = setup(source);
    await live.current();
    expect(background).toHaveLength(0);

    advance(TTL);
    expect((await live.current()).facts).toBe(first);
    expect(background).toHaveLength(1);
    await settle();
    expect((await live.current()).facts).toBe(second);
  });

  it("keeps the same object when a reload brings nothing new, so the prompt isn't rebuilt", async () => {
    const { source } = scriptedSource([fromCms(), fromCms()]);
    const { live, settle, advance } = setup(source);
    const first = await live.current();
    advance(TTL);
    await live.current();
    await settle();
    expect((await live.current()).facts).toBe(first.facts);
  });

  it("shares one load between requests that arrive together", async () => {
    const { source, calls } = scriptedSource([fromCms()]);
    const { live } = setup(source);
    await Promise.all([live.current(), live.current(), live.current()]);
    expect(calls()).toBe(1);
  });

  it("falls back to the bundled sheet when the first load fails, and says so", async () => {
    const { source } = scriptedSource([new Error("Webflow answered 503")]);
    const { live, warnings } = setup(source);
    expect(await live.current()).toEqual({ facts: bundled, from: "bundled", lastLoadFailed: true });
    expect(warnings[0]).toContain("still using the bundled copy");
    expect(warnings[0]).toContain("503");
  });

  it("keeps the last good CMS copy when a later load fails, and says so", async () => {
    const cms = fromCms();
    const { source } = scriptedSource([cms, new Error("Languages is required")]);
    const { live, warnings, settle, advance } = setup(source);
    await live.current();
    advance(TTL);
    await live.current();
    await settle();
    expect(await live.current()).toEqual({ facts: cms, from: "webflow", lastLoadFailed: true });
    expect(warnings[0]).toContain("still using the webflow copy");
  });

  it("waits a full window before retrying a failed load", async () => {
    const { source, calls } = scriptedSource([new Error("down"), fromCms()]);
    const { live, settle, advance } = setup(source);
    await live.current();
    await live.current();
    expect(calls()).toBe(1);

    advance(TTL);
    await live.current();
    await settle();
    expect(await live.current()).toMatchObject({ from: "webflow", lastLoadFailed: false });
  });
});
