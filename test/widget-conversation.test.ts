import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Conversation, MAX_MESSAGES, toBlocks, topicName } from "../widget/conversation.js";
import { contactError, EMAIL } from "../widget/ui.js";

const priya = {
  slug: "priya-nair",
  label: "Dr. Priya Nair, chiropractor",
  name: "Dr. Priya Nair",
  title: "Chiropractor",
  bookingUrl: "/book?with=priya-nair",
  firstVisit: { price: "$130", minutes: 45 },
};
const daniel = { ...priya, slug: "daniel-reyes", label: "Daniel Reyes, physiotherapist", name: "Daniel Reyes" };

function answer(c: Conversation, question: string, reply: string) {
  const turn = c.ask(question);
  c.apply(turn.reply, { type: "tier", tier: "question", practitioners: [], handoff: false });
  c.apply(turn.reply, { type: "text", text: reply });
  c.apply(turn.reply, { type: "done", ended: false });
  return turn;
}

describe("Conversation", () => {
  it("sends the history with the new question last", () => {
    const c = new Conversation();
    answer(c, "Hours?", "7 to 8.");
    const { messages } = c.ask("Saturday?");
    expect(messages).toEqual([
      { role: "user", content: "Hours?" },
      { role: "assistant", content: "7 to 8." },
      { role: "user", content: "Saturday?" },
    ]);
    expect(c.busy).toBe(true);
  });

  it("builds the reply from text and replace events", () => {
    const c = new Conversation();
    const { reply } = c.ask("Hi");
    c.apply(reply, { type: "text", text: "Half an ans" });
    c.apply(reply, { type: "replace", text: "Sorry, my answer was cut short." });
    c.apply(reply, { type: "done", ended: false });
    expect(reply).toMatchObject({ text: "Sorry, my answer was cut short.", pending: false, failed: false });
  });

  it("leaves a failed turn out of the history, question and all", () => {
    const c = new Conversation();
    const first = c.ask("Hours?");
    c.fail(first.reply, "Sorry, something went wrong.");
    expect(c.busy).toBe(false);
    expect(c.ask("Hours, please?").messages).toEqual([{ role: "user", content: "Hours, please?" }]);
  });

  it("leaves an error event's turn out too", () => {
    const c = new Conversation();
    const first = c.ask("Hours?");
    c.apply(first.reply, { type: "error", text: "Sorry, something went wrong." });
    c.apply(first.reply, { type: "done", ended: false });
    expect(c.ask("Again?").messages).toEqual([{ role: "user", content: "Again?" }]);
  });

  it("keeps within the API's message limit and starts on a visitor message", () => {
    const c = new Conversation();
    for (let i = 0; i < 15; i++) answer(c, `Q${i}`, `A${i}`);
    const { messages } = c.ask("Last");
    expect(messages.length).toBeLessThanOrEqual(MAX_MESSAGES);
    expect(messages[0]!.role).toBe("user");
    expect(messages.at(-1)).toEqual({ role: "user", content: "Last" });
  });

  it("ends on a red flag and starts over when cleared", () => {
    const c = new Conversation();
    const { reply } = c.ask("Chest pain");
    c.apply(reply, { type: "tier", tier: "red-flag", practitioners: [], handoff: false });
    c.apply(reply, { type: "text", text: "Call 911." });
    c.apply(reply, { type: "done", ended: true });
    expect(c.ended).toBe(true);
    c.clear();
    expect(c.ended).toBe(false);
    expect(c.items).toEqual([]);
  });

  it("suggests a practitioner for the handoff only when routing named exactly one", () => {
    const c = new Conversation();
    const one = c.ask("Jaw pain");
    c.apply(one.reply, { type: "tier", tier: "concern", practitioners: [priya], handoff: false });
    expect(c.suggestedPractitioner).toEqual(priya);
    const two = c.ask("Back pain");
    c.apply(two.reply, { type: "tier", tier: "concern", practitioners: [priya, daniel], handoff: false });
    expect(c.suggestedPractitioner).toBeUndefined();
    expect(c.lastQuestion).toBe("Back pain");
  });

  it("cuts a long reply to the API's length limit when sending it back", () => {
    const c = new Conversation();
    answer(c, "Full price list?", "x".repeat(2_600));
    const { messages } = c.ask("Thanks. And parking?");
    expect(messages[1]!.content).toHaveLength(2_000);
  });

  it("drops a turn's Book buttons when it ends in an error", () => {
    const c = new Conversation();
    const { reply } = c.ask("Back pain");
    c.apply(reply, { type: "tier", tier: "concern", practitioners: [priya], handoff: false });
    c.apply(reply, { type: "text", text: "Two people" });
    c.apply(reply, { type: "error", text: "Sorry, something went wrong." });
    expect(reply).toMatchObject({ failed: true, practitioners: [], text: "Sorry, something went wrong." });
  });

  it("leaves a whitespace-only reply out of the history", () => {
    const c = new Conversation();
    answer(c, "Hours?", "\n\n");
    expect(c.ask("Hello?").messages).toEqual([
      { role: "user", content: "Hours?" },
      { role: "user", content: "Hello?" },
    ]);
  });

  it("keeps a red flag's lock when its stream stops before done", () => {
    const c = new Conversation();
    const { reply } = c.ask("Chest pain");
    c.apply(reply, { type: "tier", tier: "red-flag", practitioners: [], handoff: false });
    c.apply(reply, { type: "text", text: "Call 911." });
    c.endIncomplete(reply, "Sorry, something went wrong.");
    expect(reply).toMatchObject({ text: "Call 911.", pending: false, failed: false });
    expect(c.ended).toBe(true);
  });

  it("fails any other turn whose stream stops before done", () => {
    const c = new Conversation();
    const { reply } = c.ask("Hours?");
    c.apply(reply, { type: "text", text: "We're op" });
    c.endIncomplete(reply, "Sorry, something went wrong.");
    expect(reply).toMatchObject({ text: "Sorry, something went wrong.", failed: true });
    expect(c.ended).toBe(false);
  });

  it("trims a question to the API's length limit", () => {
    const c = new Conversation();
    expect(c.ask("x".repeat(2_500)).messages[0]!.content).toHaveLength(2_000);
  });
});

describe("toBlocks", () => {
  it("splits paragraphs and bullet lists, and drops bold markers", () => {
    expect(toBlocks("Two people treat this:\n- **Dr. Priya Nair**\n- Daniel Reyes\n\nBook below.")).toEqual([
      { kind: "p", text: "Two people treat this:" },
      { kind: "ul", items: ["Dr. Priya Nair", "Daniel Reyes"] },
      { kind: "p", text: "Book below." },
    ]);
  });
});

describe("contactError", () => {
  it.each(["sam@example.com", "403-555-0142", "+1 (403) 555 0142"])("accepts %s", (value) => {
    expect(contactError(value)).toBeNull();
  });

  it("checks emails with the same pattern as the server", () => {
    expect(EMAIL.source).toBe(z.regexes.email.source);
  });

  it.each(["", "sam@", "sam@example", "555", "call me", "maría@gmail.com", "jo@x.c", "a..b@example.com"])("rejects %j", (value) => {
    expect(contactError(value)).not.toBeNull();
  });
});

describe("topicName", () => {
  it("turns a category slug into the label's words", () => {
    expect(topicName("billing")).toBe("Billing");
    expect(topicName("first-visit")).toBe("First visit");
    expect(topicName("wcb")).toBe("WCB");
    expect(topicName("privacy")).toBe("Privacy");
  });
});
