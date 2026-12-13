import type { ChatEvent } from "../src/widget/types.js";

/**
 * Reads POST /api/chat's server-sent events. Each event is one `data:` line
 * holding a JSON ChatEvent, followed by a blank line. Chunks can split an
 * event anywhere, including inside a multi-byte character.
 */
export async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<ChatEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      // Normalise CRLF so a proxy that rewrites line endings can't split events wrongly.
      buffer = buffer.replace(/\r\n/g, "\n");

      let end: number;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const event = parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
        if (event) yield event;
      }
      if (done) {
        finished = true;
        const event = parse(buffer);
        if (event) yield event;
        return;
      }
    }
  } finally {
    // Stopped early (the caller threw or broke out): close the response, so
    // the server stops streaming the model's reply to nobody.
    if (!finished) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function parse(block: string): ChatEvent | undefined {
  const data = block
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).replace(/^ /, ""))
    .join("\n");
  if (!data) return undefined;
  try {
    const event: unknown = JSON.parse(data);
    return isChatEvent(event) ? event : undefined;
  } catch {
    return undefined;
  }
}

function isChatEvent(value: unknown): value is ChatEvent {
  if (!value || typeof value !== "object" || !("type" in value)) return false;
  const v = value as Record<string, unknown>;
  switch (v.type) {
    case "tier":
      return (
        typeof v.tier === "string" && Array.isArray(v.practitioners) && (v.handoff === undefined || typeof v.handoff === "boolean")
      );
    case "text":
    case "replace":
    case "error":
      return typeof v.text === "string";
    case "done":
      return typeof v.ended === "boolean" && (v.topic == null || typeof v.topic === "string");
    default:
      return false;
  }
}
