import { describe, expect, it } from "vitest";
import uplandSheet from "../clients/upland/fact-sheet.json" with { type: "json" };
import { liveFacts } from "../src/facts/live.js";
import type { PublicFactSheet } from "../src/facts/schema.js";
import { parseFactSheet, type FactSource } from "../src/facts/source.js";

const bundled = parseFactSheet(uplandSheet);
const fromCms = (): PublicFactSheet => ({ ...bundled, clinic: "From the CMS" });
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
  const live = liveFacts({
    source,
    bundled,
    ttlMs: TTL,
    label: "upland",
    now: () => time,
    warn: (m) => warnings.push(m),
  });
  return { live, warnings, advance: (ms: number) => (time += ms) };
}

describe("live facts", () => {
  it("uses the bundled sheet when there's no live source", async () => {
    const { live } = setup(null);
    expect(await live.current()).toEqual({ facts: bundled, from: "bundled" });
  });

  it("loads from the source and reuses the load until the window ends", async () => {
    const cms = fromCms();
    const { source, calls } = scriptedSource([cms]);
    const { live, advance } = setup(source);

    expect(await live.current()).toEqual({ facts: cms, from: "webflow" });
    advance(TTL - 1);
    await live.current();
    expect(calls()).toBe(1);

    advance(1);
    await live.current();
    expect(calls()).toBe(2);
  });

  it("returns the same object while nothing reloads, so the prompt isn't rebuilt", async () => {
    const { source } = scriptedSource([fromCms()]);
    const { live } = setup(source);
    const first = await live.current();
    expect((await live.current()).facts).toBe(first.facts);
  });

  it("shares one load between requests that arrive together", async () => {
    const { source, calls } = scriptedSource([fromCms()]);
    const { live } = setup(source);
    await Promise.all([live.current(), live.current(), live.current()]);
    expect(calls()).toBe(1);
  });

  it("falls back to the bundled sheet when the first load fails", async () => {
    const { source } = scriptedSource([new Error("Webflow answered 503")]);
    const { live, warnings } = setup(source);
    expect(await live.current()).toEqual({ facts: bundled, from: "bundled" });
    expect(warnings[0]).toContain("still using the bundled copy");
    expect(warnings[0]).toContain("503");
  });

  it("keeps the last good CMS copy when a later load fails", async () => {
    const cms = fromCms();
    const { source } = scriptedSource([cms, new Error("Languages is required")]);
    const { live, warnings, advance } = setup(source);
    await live.current();
    advance(TTL);
    expect(await live.current()).toEqual({ facts: cms, from: "webflow" });
    expect(warnings[0]).toContain("still using the webflow copy");
  });

  it("waits a full window before retrying a failed load", async () => {
    const { source, calls } = scriptedSource([new Error("down"), fromCms()]);
    const { live, advance } = setup(source);
    await live.current();
    await live.current();
    expect(calls()).toBe(1);

    advance(TTL);
    expect((await live.current()).from).toBe("webflow");
  });
});
