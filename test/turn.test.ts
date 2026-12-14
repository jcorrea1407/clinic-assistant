import { describe, expect, it, vi } from "vitest";
import uplandSheet from "../clients/upland/fact-sheet.json" with { type: "json" };
import { classificationSchema, classifyNote, runTurn, type ChatEvent } from "../src/chat/turn.js";
import { parseFactSheet } from "../src/facts/source.js";
import type { ChatMessage, ModelProvider } from "../src/model/provider.js";
import { buildSystemPrompt } from "../src/prompt/system.js";
import { classified, fakeProvider, usage } from "./fake-provider.js";

const facts = parseFactSheet(uplandSheet);
const systemPrompt = buildSystemPrompt(facts);
const redFlag = facts.collections.clinicFacts.find((f) => f.slug === "red-flag-message")!.value;

async function turn(provider: ModelProvider, messages: ChatMessage[] = [{ role: "user", content: "Hi" }]) {
  const events: ChatEvent[] = [];
  for await (const e of runTurn({ facts, systemPrompt, provider, messages })) events.push(e);
  return events;
}

describe("a red flag", () => {
  it("shows the fixed message, ends the conversation, and never calls the reply model", async () => {
    const { provider, calls } = fakeProvider({ classify: classified("red-flag") });
    const events = await turn(provider, [{ role: "user", content: "I have chest pain" }]);

    expect(events).toEqual([
      { type: "tier", tier: "red-flag", practitioners: [], handoff: false },
      { type: "text", text: redFlag },
      { type: "done", ended: true },
    ]);
    expect(calls.stream).toHaveLength(0);
  });

  it("stays the only answer for the rest of the conversation", async () => {
    const { provider, calls } = fakeProvider({ classify: classified("question") });
    const events = await turn(provider, [
      { role: "user", content: "I have chest pain" },
      { role: "assistant", content: redFlag },
      { role: "user", content: "Ok, what are your hours?" },
    ]);

    expect(events.find((e) => e.type === "text")).toEqual({ type: "text", text: redFlag });
    expect(events.at(-1)).toEqual({ type: "done", ended: true });
    expect(calls.classify).toHaveLength(0);
    expect(calls.stream).toHaveLength(0);
  });
});

describe("a concern", () => {
  it("sends the concern's practitioners with booking links, and tells the reply model who they are", async () => {
    const { provider, calls } = fakeProvider({ classify: classified("concern", "back-and-neck"), reply: ["You can ", "see…"] });
    const events = await turn(provider, [{ role: "user", content: "My back hurts" }]);

    expect(events).toEqual([
      {
        type: "tier",
        tier: "concern",
        practitioners: [
          {
            slug: "priya-nair",
            label: "Dr. Priya Nair, chiropractor",
            name: "Dr. Priya Nair",
            title: "Chiropractor",
            bookingUrl: "/book?with=priya-nair",
            firstVisit: { price: "$130", minutes: 45 },
          },
          {
            slug: "daniel-reyes",
            label: "Daniel Reyes, physiotherapist",
            name: "Daniel Reyes",
            title: "Physiotherapist",
            bookingUrl: "/book?with=daniel-reyes",
            firstVisit: { price: "$140", minutes: 60 },
          },
        ],
        handoff: false,
      },
      { type: "text", text: "You can " },
      { type: "text", text: "see…" },
      { type: "done", ended: false },
    ]);
    expect(calls.stream[0]!.note).toContain("Dr. Priya Nair, chiropractor");
  });

  it("labels massage therapists as RMTs without naming a regulator", async () => {
    const { provider } = fakeProvider({ classify: classified("concern", "muscle-tension-and-stress") });
    const tier = (await turn(provider)).find((e) => e.type === "tier");
    expect(tier).toMatchObject({
      practitioners: [
        // Massage is priced by length, not first visit, so no price on these rows.
        { label: "Hannah Brooks, registered massage therapist (RMT)", firstVisit: null },
        { label: "Liam Fraser, registered massage therapist (RMT)", firstVisit: null },
      ],
    });
  });
});

describe("an advice request", () => {
  it("is passed to the reply model as a request to decline, with booking options", async () => {
    const { provider, calls } = fakeProvider({ classify: classified("advice-request", "sports-injuries") });
    const events = await turn(provider, [{ role: "user", content: "Should I ice my ankle?" }]);

    expect(events[0]).toMatchObject({ type: "tier", tier: "advice-request" });
    expect(calls.stream[0]!.note).toMatch(/asks for treatment advice\. Decline/);
  });

  it("shows the Ask the front desk button, and tells the model to point to it, when no concern fits", async () => {
    const { provider, calls } = fakeProvider({ classify: classified("advice-request") });
    const events = await turn(provider, [{ role: "user", content: "Should I take ibuprofen?" }]);
    expect(events[0]).toMatchObject({ type: "tier", practitioners: [], handoff: true });
    expect(calls.stream[0]!.note).toContain('An "Ask the front desk" button is shown under this reply');
    expect(calls.stream[0]!.note).toContain("No booking buttons are shown");
  });
});

describe("a question", () => {
  it("gets no practitioner buttons", async () => {
    const { provider, calls } = fakeProvider({ classify: classified("question", "back-and-neck") });
    const events = await turn(provider);
    expect(events[0]).toEqual({ type: "tier", tier: "question", practitioners: [], handoff: false });
    expect(calls.stream[0]!.note).toContain("Answer it from the fact sheet only");
    // Otherwise the model points the visitor to buttons that aren't there.
    expect(calls.stream[0]!.note).toContain("No booking buttons are shown");
  });
});

describe("the front-desk handoff", () => {
  const tierOf = async (c: ReturnType<typeof classified>) => {
    const { provider, calls } = fakeProvider({ classify: c, reply: ["Ok."] });
    const events = await turn(provider);
    return { tier: events[0], note: calls.stream[0]!.note, done: events.at(-1) };
  };

  it("is off for a question the facts answer, and the note points to the link under the box", async () => {
    const { tier, note, done } = await tierOf(classified("question", null, "hours"));
    expect(tier).toMatchObject({ handoff: false });
    expect(note).toContain("Answer it from the fact sheet only");
    expect(note).toContain('"Ask the front desk" under the message box');
    expect(done).toEqual({ type: "done", ended: false, topic: "hours" });
  });

  it("is on when the classifier says the question goes to the front desk", async () => {
    const { tier, note } = await tierOf(classified("question", null, null, true));
    expect(tier).toMatchObject({ handoff: true });
    expect(note).toContain("question for the front desk");
    expect(note).toContain('An "Ask the front desk" button is shown under this reply');
  });

  it("stays off for a question with no topic that isn't for the front desk (a greeting, a practitioner question)", async () => {
    const { tier, note } = await tierOf(classified("question", null, null, false));
    expect(tier).toMatchObject({ handoff: false });
    expect(note).toContain("Answer it from the fact sheet only");
  });

  it("drops the source label when a question with a topic is handed off", async () => {
    const { tier, done } = await tierOf(classified("question", null, "car-accidents", true));
    expect(tier).toMatchObject({ handoff: true });
    expect(done).toEqual({ type: "done", ended: false });
  });

  it("is a classifier field that reads as false when missing or bad", () => {
    const schema = classificationSchema(facts);
    expect(schema.parse({ tier: "question", concern: null, topic: null }).frontDesk).toBe(false);
    expect(schema.parse({ tier: "question", concern: null, topic: null, frontDesk: "yes" }).frontDesk).toBe(false);
    expect(schema.parse({ tier: "question", concern: null, topic: null, frontDesk: true }).frontDesk).toBe(true);
  });

  it("is on for a concern that matches nothing, and off when there are practitioners to book", async () => {
    expect((await tierOf(classified("concern"))).tier).toMatchObject({ handoff: true });
    expect((await tierOf(classified("concern", "back-and-neck"))).tier).toMatchObject({ handoff: false });
    expect((await tierOf(classified("advice-request", "sports-injuries"))).tier).toMatchObject({ handoff: false });
  });

  it("is asked for in the classify note", () => {
    expect(classifyNote(facts)).toContain('"frontDesk": true | false');
  });
});

describe("failures", () => {
  it("shows fixed text, never generated text, when classification is refused", async () => {
    const { provider, calls } = fakeProvider({ classify: { ok: false, reason: "refusal", usage } });
    const events = await turn(provider);
    expect(events).toEqual([
      {
        type: "error",
        text: "Sorry, something went wrong on my side. If this may be an emergency, call 911. Otherwise, please call the front desk at 403-555-0142.",
      },
      { type: "done", ended: false },
    ]);
    expect(calls.stream).toHaveLength(0);
    expect(calls.classify).toHaveLength(1);
  });

  it("retries once when the classification doesn't parse", async () => {
    const { provider, calls } = fakeProvider({
      classify: [{ ok: false, reason: "invalid", usage }, classified("red-flag")],
    });
    const events = await turn(provider, [{ role: "user", content: "I have chest pain" }]);
    expect(calls.classify).toHaveLength(2);
    expect(events[1]).toEqual({ type: "text", text: redFlag });
  });

  it("gives up after a second failure, with the emergency line", async () => {
    const throws = () => {
      throw new Error("network");
    };
    const { provider, calls } = fakeProvider({ classify: [throws, throws] });
    const events = await turn(provider);
    expect(calls.classify).toHaveLength(2);
    expect(events[0]).toMatchObject({ type: "error", text: expect.stringContaining("call 911") });
  });

  it("shows fixed text when the classify call throws", async () => {
    const { provider } = fakeProvider({
      classify: () => {
        throw new Error("network");
      },
    });
    expect((await turn(provider))[0]).toMatchObject({ type: "error" });
  });

  it("clears the declined model's text when a fallback takes over, then streams the fallback's reply", async () => {
    const { provider } = fakeProvider({ reply: ["You could ice", { type: "restart" }, "Sorry, I can't advise on that."] });
    const events = await turn(provider);
    expect(events.slice(1)).toEqual([
      { type: "text", text: "You could ice" },
      { type: "replace", text: "" },
      { type: "text", text: "Sorry, I can't advise on that." },
      { type: "done", ended: false },
    ]);
  });

  it.each(["max_tokens", "other"] as const)("replaces a reply that stopped unfinished (%s)", async (stopReason) => {
    const { provider } = fakeProvider({ classify: classified("question", null, "hours"), reply: ["Our Saturday hours are"], stopReason });
    const events = await turn(provider);
    expect(events.slice(-2)).toEqual([
      { type: "replace", text: "Sorry, my answer was cut short. You can ask the front desk at 403-555-0142." },
      { type: "done", ended: false },
    ]);
  });

  it("ends a reply whose stream throws with the fixed failure as an error", async () => {
    const { provider } = fakeProvider({});
    provider.stream = async function* () {
      yield { type: "text", text: "Half an an" };
      throw new Error("connection reset");
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
    const events = await turn(provider);
    expect(events.slice(-2)).toEqual([
      {
        type: "error",
        text: "Sorry, something went wrong on my side. If this may be an emergency, call 911. Otherwise, please call the front desk at 403-555-0142.",
      },
      { type: "done", ended: false },
    ]);
    vi.restoreAllMocks();
  });

  it("replaces a reply that was declined mid-stream", async () => {
    const { provider } = fakeProvider({ reply: ["Partial"], stopReason: "refusal" });
    const events = await turn(provider);
    expect(events.slice(-2)).toEqual([
      { type: "replace", text: "Sorry, I can't help with that here. You can ask the front desk at 403-555-0142." },
      { type: "done", ended: false },
    ]);
  });
});

describe("the source topic", () => {
  it("is sent with done when a question's reply finishes", async () => {
    const { provider } = fakeProvider({ classify: classified("question", null, "billing"), reply: ["Yes."] });
    expect((await turn(provider)).at(-1)).toEqual({ type: "done", ended: false, topic: "billing" });
  });

  it("isn't sent when the fact sheet doesn't answer the question", async () => {
    const { provider } = fakeProvider({ classify: classified("question", null, null) });
    expect((await turn(provider)).at(-1)).toEqual({ type: "done", ended: false });
  });

  it("isn't sent for a concern, even if the model names one", async () => {
    const { provider } = fakeProvider({ classify: classified("concern", "back-and-neck", "prices") });
    expect((await turn(provider)).at(-1)).toEqual({ type: "done", ended: false });
  });

  it("isn't sent when the reply is declined, cut short or stopped for another reason", async () => {
    for (const stopReason of ["refusal", "max_tokens", "other"] as const) {
      const { provider } = fakeProvider({ classify: classified("question", null, "billing"), reply: ["Partial"], stopReason });
      expect((await turn(provider)).at(-1)).toEqual({ type: "done", ended: false });
    }
  });

  it("is asked for in the classify note, with the visible categories only", () => {
    const note = classifyNote(facts);
    expect(note).toContain('"topic": "<category>" | null');
    expect(note).toMatch(/The categories: .*billing.*privacy.*wcb/);
    expect(note).not.toMatch(/The categories: .*site/);
  });
});

describe("the classification schema", () => {
  it("keeps a concern slug from the fact sheet", () => {
    const schema = classificationSchema(facts);
    expect(schema.safeParse({ tier: "concern", concern: "back-and-neck" }).data).toEqual({
      tier: "concern",
      concern: "back-and-neck",
      topic: null,
      frontDesk: false,
    });
  });

  it.each([
    ["an unknown slug", { tier: "red-flag", concern: "lower-back" }],
    ["no concern key", { tier: "red-flag" }],
    ["the note's placeholder", { tier: "red-flag", concern: "<slug>" }],
  ])("keeps a red flag when the concern is %s, and drops the concern", (_name, output) => {
    expect(classificationSchema(facts).parse(output)).toEqual({ tier: "red-flag", concern: null, topic: null, frontDesk: false });
  });

  it("keeps a known topic and drops an unknown or site-only one", () => {
    const schema = classificationSchema(facts);
    expect(schema.parse({ tier: "question", concern: null, topic: "billing" }).topic).toBe("billing");
    expect(schema.parse({ tier: "question", concern: null, topic: "wcb" }).topic).toBe("wcb");
    for (const bad of ["insurance", "site", "<category>"]) {
      expect(schema.parse({ tier: "question", concern: null, topic: bad }).topic).toBeNull();
    }
  });

  it("still rejects an unknown tier", () => {
    expect(classificationSchema(facts).safeParse({ tier: "emergency", concern: null }).success).toBe(false);
  });
});

describe("the system prompt", () => {
  it("is byte-identical every time it's built, so it can be cached", () => {
    expect(buildSystemPrompt(parseFactSheet(structuredClone(uplandSheet)))).toBe(systemPrompt);
  });

  it("contains the facts but no internal notes and no emergency text", () => {
    expect(systemPrompt).toContain("403-555-0142");
    expect(systemPrompt).not.toContain("internalNote");
    expect(systemPrompt).not.toContain("Practitioner review needed");
  });
});
