import type { ChatEvent, PractitionerLink, Tier } from "../src/widget/types.js";

// The conversation as the widget holds it. The server stores nothing, so this
// is the only copy: it lives in memory and is gone when the page reloads.

/** The API's limits (src/chat/handler.ts). */
export const MAX_MESSAGES = 20;
export const MAX_LENGTH = 2_000;

export interface VisitorItem {
  kind: "visitor";
  text: string;
}

export interface AssistantItem {
  kind: "assistant";
  text: string;
  tier: Tier | null;
  practitioners: PractitionerLink[];
  /** The server passed this to the front desk: show "Ask the front desk" under the reply. */
  handoff: boolean;
  /** Waiting for the reply, or still streaming it. */
  pending: boolean;
  /** The turn failed; `text` is the fixed failure message. Left out of the history sent back. */
  failed: boolean;
  /** The fact-sheet category that answered it, for the source label. */
  topic: string | null;
}

export type Item = VisitorItem | AssistantItem;

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export class Conversation {
  items: Item[] = [];
  /** A red flag ended the conversation: no more input until it's cleared. */
  ended = false;

  get busy(): boolean {
    return this.items.some((item) => item.kind === "assistant" && item.pending);
  }

  /** The visitor's latest message, for the handoff form. */
  get lastQuestion(): string {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const item = this.items[i]!;
      if (item.kind === "visitor") return item.text;
    }
    return "";
  }

  /** The visitor's message that a reply answered, for a button under an older reply. */
  questionFor(reply: AssistantItem): string {
    const i = this.items.indexOf(reply);
    for (let j = i - 1; j >= 0; j--) {
      const item = this.items[j]!;
      if (item.kind === "visitor") return item.text;
    }
    return this.lastQuestion;
  }

  /** The practitioner to tag a handoff with: only when the last routing named exactly one. */
  get suggestedPractitioner(): PractitionerLink | undefined {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const item = this.items[i]!;
      if (item.kind === "assistant" && item.practitioners.length > 0) {
        return item.practitioners.length === 1 ? item.practitioners[0] : undefined;
      }
    }
    return undefined;
  }

  /** Adds the visitor's message and an empty reply to fill. Returns the request's messages. */
  ask(text: string): { reply: AssistantItem; messages: ChatMessage[] } {
    const question = text.trim().slice(0, MAX_LENGTH);
    this.items.push({ kind: "visitor", text: question });
    const reply: AssistantItem = {
      kind: "assistant",
      text: "",
      tier: null,
      practitioners: [],
      handoff: false,
      pending: true,
      failed: false,
      topic: null,
    };
    this.items.push(reply);
    return { reply, messages: this.history() };
  }

  /** Applies one server event to the reply. */
  apply(reply: AssistantItem, event: ChatEvent): void {
    switch (event.type) {
      case "tier":
        reply.tier = event.tier;
        reply.practitioners = event.practitioners;
        // An older server sends no flag: no button, as before.
        reply.handoff = event.handoff === true;
        break;
      case "text":
        reply.text += event.text;
        break;
      case "replace":
        reply.text = event.text;
        break;
      case "error":
        reply.text = event.text;
        reply.failed = true;
        reply.practitioners = [];
        break;
      case "done":
        reply.pending = false;
        reply.topic = event.topic ?? null;
        if (event.ended) this.ended = true;
        break;
    }
  }

  /** The request failed before the server answered, or the stream broke off. */
  fail(reply: AssistantItem, text: string): void {
    reply.text = text;
    reply.failed = true;
    reply.pending = false;
    reply.practitioners = [];
  }

  /**
   * The stream stopped before `done`. A red flag still ends the conversation:
   * its fixed text stays if it arrived, and the box locks either way.
   */
  endIncomplete(reply: AssistantItem, errorText: string): void {
    if (reply.tier === "red-flag") {
      if (!reply.text) reply.text = errorText;
      reply.pending = false;
      this.ended = true;
      return;
    }
    this.fail(reply, errorText);
  }

  /** "Start a new chat". */
  clear(): void {
    this.items = [];
    this.ended = false;
  }

  /**
   * What the server needs: every completed exchange, newest last, within the
   * API's message limit. Failed turns are left out, visitor message and all,
   * so the history keeps alternating.
   */
  history(): ChatMessage[] {
    const messages: ChatMessage[] = [];
    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i]!;
      const next = this.items[i + 1];
      if (item.kind === "visitor") {
        if (next?.kind === "assistant" && next.failed) {
          i++;
          continue;
        }
        messages.push({ role: "user", content: item.text });
      } else if (!item.pending && !item.failed && item.text.trim()) {
        // The API takes up to 2,000 characters per message (after trimming), and
        // a reply can be longer (a full price list). The start is enough context.
        messages.push({ role: "assistant", content: item.text.trim().slice(0, MAX_LENGTH) });
      }
    }
    let trimmed = messages.slice(-MAX_MESSAGES);
    // Start on a visitor message, as a conversation does.
    while (trimmed.length > 1 && trimmed[0]!.role === "assistant") trimmed = trimmed.slice(1);
    return trimmed;
  }
}

/** "billing" → "Billing", "first-visit" → "First visit", "wcb" → "WCB". */
export function topicName(slug: string): string {
  if (ACRONYMS.has(slug)) return slug.toUpperCase();
  const words = slug.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
const ACRONYMS = new Set(["wcb"]);

/**
 * Splits a reply into paragraphs and bullet lists, so a model's "- " list
 * reads as a list. Everything is rendered as text, never as HTML.
 */
export type Block = { kind: "p"; text: string } | { kind: "ul"; items: string[] };

export function toBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  for (const chunk of text.replace(/\*\*(.+?)\*\*/g, "$1").split(/\n{2,}/)) {
    const lines = chunk.split("\n").filter((line) => line.trim());
    let paragraph: string[] = [];
    let list: string[] = [];
    const flushParagraph = () => {
      if (paragraph.length) blocks.push({ kind: "p", text: paragraph.join(" ") });
      paragraph = [];
    };
    const flushList = () => {
      if (list.length) blocks.push({ kind: "ul", items: list });
      list = [];
    };
    for (const line of lines) {
      const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
      if (bullet) {
        flushParagraph();
        list.push(bullet[1]!.trim());
      } else {
        flushList();
        paragraph.push(line.trim());
      }
    }
    flushParagraph();
    flushList();
  }
  return blocks;
}
