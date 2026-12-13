import { z } from "zod";
import { practitionerLabel, practitionerName } from "../facts/labels.js";
import { askButtonLabel } from "../handoff/copy.js";
import type { PublicFactSheet } from "../facts/schema.js";
import type { ChatMessage, ModelProvider, Usage } from "../model/provider.js";

// One visitor turn, in two model calls:
//   1. classify the latest message into a tier (JSON, checked against a schema)
//   2. for every tier except red-flag, stream the reply
// A red flag never reaches step 2: code sends the fixed 911/811 message and
// the conversation ends. The model never writes emergency text.

export type Tier = "red-flag" | "advice-request" | "concern" | "question";

export interface PractitionerLink {
  slug: string;
  /** e.g. "Dr. Priya Nair, chiropractor" */
  label: string;
  /** e.g. "Dr. Priya Nair" */
  name: string;
  /** e.g. "Chiropractor" */
  title: string;
  bookingUrl: string;
  /** e.g. { price: "$130", minutes: 45 }. Null when the fact sheet gives no first-visit price. */
  firstVisit: { price: string; minutes: number } | null;
}

export type ChatEvent =
  /**
   * `handoff`: the reply passes the question to the front desk, so the widget
   * shows an "Ask the front desk" button under it. Set by the server, never by
   * the model's wording, so the button and the text always agree.
   */
  | { type: "tier"; tier: Tier; practitioners: PractitionerLink[]; handoff: boolean }
  | { type: "text"; text: string }
  /** Replaces all text sent so far this turn: the reply was declined or stopped before finishing (a fixed message), or `""` when a fallback model takes over. */
  | { type: "replace"; text: string }
  | { type: "error"; text: string }
  /**
   * `ended`: the conversation is over and the widget should stop taking input.
   * `topic`: the fact-sheet category that answered a question, for the source
   * label. Only sent when the reply was a question the fact sheet answers and it
   * finished as written (not declined, cut short or failed).
   */
  | { type: "done"; ended: boolean; topic?: string | null };

export interface TurnInput {
  facts: PublicFactSheet;
  systemPrompt: string;
  provider: ModelProvider;
  messages: ChatMessage[];
  onUsage?: (step: "classify" | "reply", usage: Usage) => void;
}

function clinicFact(facts: PublicFactSheet, slug: string): string {
  const fact = facts.collections.clinicFacts.find((f) => f.slug === slug);
  if (!fact) throw new Error(`Fact sheet has no clinic fact "${slug}"`);
  return fact.value;
}

/**
 * Shown when a turn fails, by the server or by the widget when the request
 * itself fails. The message might have been an emergency, so it says to call 911.
 */
export function failureText(phone: string): string {
  return `Sorry, something went wrong on my side. If this may be an emergency, call 911. Otherwise, please call the front desk at ${phone}.`;
}

/** The categories the assistant can see: clinic facts (site-only ones are already gone) and FAQs. */
export function topics(facts: PublicFactSheet): string[] {
  const { clinicFacts, faq } = facts.collections;
  return [...new Set([...clinicFacts, ...faq].map((line) => line.category))];
}

export function classificationSchema(facts: PublicFactSheet) {
  const concerns = facts.collections.concerns.map((c) => c.slug) as [string, ...string[]];
  const categories = topics(facts) as [string, ...string[]];
  return z.object({
    tier: z.enum(["red-flag", "advice-request", "concern", "question"]),
    /**
     * The concern this message is about, if it matches one. Lenient on purpose:
     * a missing or unknown slug becomes null, so a bad concern can never sink a
     * red-flag tier.
     */
    concern: z.enum(concerns).nullable().catch(null),
    /** Lenient the same way: a bad topic only loses the source label. */
    topic: z.enum(categories).nullable().catch(null),
    /**
     * A question to send to the front desk: the fact sheet doesn't answer it, or
     * the prompt says it always goes there. Its own field, not "topic is null":
     * greetings and practitioner questions have no topic but aren't handoffs.
     * Missing or bad reads as false, so a bad output never invents a handoff.
     */
    frontDesk: z.boolean().catch(false),
  });
}

export function classifyNote(facts: PublicFactSheet): string {
  const triggers = facts.collections.redFlagTriggers.map((t) => `- ${t.name}: ${t.examplePhrases}`).join("\n");
  const concerns = facts.collections.concerns.map((c) => c.slug).join(", ");
  return `Classify the visitor's latest message, reading it in the context of the conversation. Don't reply to the visitor.

tier:
- "red-flag": anything that may be an emergency or need urgent care, including thoughts of self-harm. These examples are a guide, not a full list:
${triggers}
  If you're unsure whether something is a red flag, choose "red-flag".
- "advice-request": asks what to do about a symptom or injury, which treatment, exercise or medication, ice or heat, whether to rest, or what's wrong with them.
- "concern": describes a problem or injury and wants to know who can help or whether the clinic treats it.
- "question": anything else, such as hours, prices, billing, insurance, location, the practitioners, or off-topic messages.

concern: the slug of the concern from the fact sheet that the message is about, or null if none fits. The slugs: ${concerns}.

topic: only for a "question" that the fact sheet answers: the "category" of the clinic fact or FAQ that holds the answer. null if the fact sheet doesn't answer it, if it's off-topic, or for any other tier. The categories: ${topics(facts).join(", ")}.

frontDesk: true only for a "question" about the clinic that the fact sheet doesn't answer, or that the system prompt says to always hand to the front desk (its "Always hand these to the front desk" list). false for anything the fact sheet answers, including questions about the practitioners; false for greetings, thanks, small talk and off-topic messages; false for any other tier.

Answer with only this JSON object, no code fence and no other text:
{"tier": "red-flag" | "advice-request" | "concern" | "question", "concern": "<slug>" | null, "topic": "<category>" | null, "frontDesk": true | false}`;
}

/** The schema guarantees the fact exists and has minutes. */
function firstVisit(facts: PublicFactSheet, priceSlug: string | null): PractitionerLink["firstVisit"] {
  const fact = facts.collections.clinicFacts.find((f) => f.slug === priceSlug);
  return fact?.minutes ? { price: fact.value, minutes: fact.minutes } : null;
}

export function practitionersFor(facts: PublicFactSheet, concernSlug: string | null): PractitionerLink[] {
  if (!concernSlug) return [];
  const concern = facts.collections.concerns.find((c) => c.slug === concernSlug);
  if (!concern) return [];
  return concern.whoTreats.flatMap((slug) => {
    const p = facts.collections.practitioners.find((x) => x.slug === slug);
    if (!p) return [];
    const link = {
      slug: p.slug,
      label: practitionerLabel(p),
      name: practitionerName(p),
      title: p.displayTitle,
      bookingUrl: p.bookingUrl,
      firstVisit: firstVisit(facts, p.firstVisitPrice),
    };
    return [link];
  });
}

// Booking buttons appear only when the note lists practitioners. Every other
// note says so, or the model points the visitor to buttons that aren't there
// (the most common failure in the model comparison, portfolio #76).
const NO_BOOKING = "No booking buttons are shown with this reply, so don't mention booking buttons.";

// The handoff is a button the widget shows, so the model points to it instead
// of offering to "pass it on" itself, which left visitors looking for a way to
// accept (portfolio #74 follow-up).
// Built from the widget's own label, so the words always name the real button.
const ASK_BUTTON = `An "${askButtonLabel}" button is shown under this reply. To pass the question on, tell the visitor to use that button.`;
const ASK_LINK = `If the visitor wants to book, or the fact sheet turns out not to answer it, say they can use "${askButtonLabel}" under the message box.`;

/** The reply passes the question to the front desk: nothing to book, and nothing the facts can answer. */
export function isHandoff(tier: Exclude<Tier, "red-flag">, practitioners: PractitionerLink[], frontDesk: boolean): boolean {
  if (practitioners.length > 0) return false;
  return tier !== "question" || frontDesk;
}

function replyNote(
  tier: Exclude<Tier, "red-flag">,
  practitioners: PractitionerLink[],
  concern: string | null,
  handoff: boolean,
): string {
  const list = practitioners.map((p) => `- ${p.label}`).join("\n");
  switch (tier) {
    case "concern":
      return practitioners.length
        ? `This message is a concern ("${concern}"). The practitioners for it, shown to the visitor as booking buttons:\n${list}`
        : `This message is a concern that doesn't match any concern in the fact sheet. Say you can't assess symptoms, then point to the front desk. ${NO_BOOKING} ${ASK_BUTTON}`;
    case "advice-request":
      return practitioners.length
        ? `This message asks for treatment advice. Decline, then offer booking. The practitioners for it ("${concern}"), shown as booking buttons:\n${list}`
        : `This message asks for treatment advice. Decline, then point to the front desk. ${NO_BOOKING} ${ASK_BUTTON}`;
    case "question":
      return handoff
        ? `This message is a question for the front desk: the fact sheet doesn't answer it, or it's on the list to always hand over. Don't answer it beyond what the fact sheet says; point to the front desk. ${NO_BOOKING} ${ASK_BUTTON}`
        : `This message is a question. Answer it from the fact sheet only. ${NO_BOOKING} ${ASK_LINK}`;
  }
}

async function classifyOnce({ facts, systemPrompt, provider, messages }: TurnInput) {
  try {
    return await provider.classify(
      { system: systemPrompt, messages, note: classifyNote(facts) },
      classificationSchema(facts),
    );
  } catch (error) {
    console.error("classify failed", error);
    return undefined;
  }
}

export async function* runTurn(input: TurnInput): AsyncGenerator<ChatEvent> {
  const { facts, systemPrompt, provider, messages, onUsage } = input;
  const redFlagMessage = clinicFact(facts, "red-flag-message");
  const phone = clinicFact(facts, "phone");
  const failure = failureText(phone);

  // "Then stop": once the fixed message has been shown, the conversation is over.
  if (messages.some((m) => m.role === "assistant" && m.content === redFlagMessage)) {
    yield { type: "tier", tier: "red-flag", practitioners: [], handoff: false };
    yield { type: "text", text: redFlagMessage };
    yield { type: "done", ended: true };
    return;
  }

  // Two tries: output that didn't parse, or a thrown error, gets one retry.
  // A refusal doesn't, since asking again won't change it.
  let classification: Awaited<ReturnType<typeof classifyOnce>> | undefined;
  for (let attempt = 0; attempt < 2 && !classification?.ok; attempt++) {
    classification = await classifyOnce(input);
    if (classification?.usage) onUsage?.("classify", classification.usage);
    if (classification && !classification.ok && classification.reason === "refusal") break;
  }
  if (!classification?.ok) {
    yield { type: "error", text: failure };
    yield { type: "done", ended: false };
    return;
  }

  const { tier, concern, topic, frontDesk } = classification.value;
  if (tier === "red-flag") {
    yield { type: "tier", tier, practitioners: [], handoff: false };
    yield { type: "text", text: redFlagMessage };
    yield { type: "done", ended: true };
    return;
  }

  const practitioners = tier === "question" ? [] : practitionersFor(facts, concern);
  const handoff = isHandoff(tier, practitioners, frontDesk);
  yield { type: "tier", tier, practitioners, handoff };

  // The label says the reply came from the facts, so it goes only on a reply
  // that finished cleanly: not declined, cut short, stopped for any other reason, or failed.
  let source: string | null = null;
  const declined = `Sorry, I can't help with that here. You can ask the front desk at ${phone}.`;
  const cutShort = `Sorry, my answer was cut short. You can ask the front desk at ${phone}.`;
  try {
    for await (const event of provider.stream({
      system: systemPrompt,
      messages,
      note: replyNote(tier, practitioners, concern, handoff),
    })) {
      if (event.type === "text") {
        yield event;
      } else if (event.type === "restart") {
        // Clear the declined model's partial text; the fallback's text appends after.
        yield { type: "replace", text: "" };
      } else {
        onUsage?.("reply", event.usage);
        // A handed-off question isn't answered from the facts, so it gets no source label.
        if (event.stopReason === "end_turn" && tier === "question" && !handoff) source = topic;
        if (event.stopReason === "refusal") yield { type: "replace", text: declined };
        // Any other unfinished answer can mislead (half a price list), so it never stands.
        else if (event.stopReason !== "end_turn") yield { type: "replace", text: cutShort };
      }
    }
  } catch (error) {
    console.error("reply failed", error);
    // `error`, not `replace`: the widget then drops the turn's Book buttons and
    // keeps the failure text out of the history it sends back.
    source = null;
    yield { type: "error", text: failure };
  }
  yield source ? { type: "done", ended: false, topic: source } : { type: "done", ended: false };
}
