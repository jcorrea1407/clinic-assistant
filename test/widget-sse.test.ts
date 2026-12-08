import { describe, expect, it } from "vitest";
import { readEvents } from "../widget/sse.js";

function stream(chunks: (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
      controller.close();
    },
  });
}

async function all(body: ReadableStream<Uint8Array>) {
  const events = [];
  for await (const event of readEvents(body)) events.push(event);
  return events;
}

describe("readEvents", () => {
  it("reads one event per data line", async () => {
    const body = stream([
      'data: {"type":"tier","tier":"question","practitioners":[]}\n\n',
      'data: {"type":"text","text":"Hi"}\n\n',
      'data: {"type":"done","ended":false}\n\n',
    ]);
    expect(await all(body)).toEqual([
      { type: "tier", tier: "question", practitioners: [] },
      { type: "text", text: "Hi" },
      { type: "done", ended: false },
    ]);
  });

  it("joins an event split across chunks, even inside a multi-byte character", async () => {
    const bytes = new TextEncoder().encode('data: {"type":"text","text":"Café ✓"}\n\n');
    const cut = bytes.indexOf(0xc3) + 1; // inside the é
    expect(await all(stream([bytes.slice(0, cut), bytes.slice(cut)]))).toEqual([{ type: "text", text: "Café ✓" }]);
  });

  it("handles CRLF line endings and a last event with no blank line after it", async () => {
    const body = stream(['data: {"type":"text","text":"a"}\r\n\r\n', 'data: {"type":"done","ended":true}']);
    expect(await all(body)).toEqual([
      { type: "text", text: "a" },
      { type: "done", ended: true },
    ]);
  });

  it("cancels the response when the reader stops early", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"text","text":"a"}\n\n'));
      },
      cancel() {
        cancelled = true;
      },
    });
    for await (const _event of readEvents(body)) break;
    expect(cancelled).toBe(true);
  });

  it("skips anything that isn't a known event", async () => {
    const body = stream([": comment\n\n", "data: not json\n\n", 'data: {"type":"other"}\n\n', 'data: {"type":"text"}\n\n']);
    expect(await all(body)).toEqual([]);
  });

  it("reads a done event's topic, accepts a null one and skips one that isn't text", async () => {
    const body = stream([
      'data: {"type":"done","ended":false,"topic":"billing"}\n\n',
      'data: {"type":"done","ended":false,"topic":null}\n\n',
      'data: {"type":"done","ended":false,"topic":3}\n\n',
    ]);
    expect(await all(body)).toEqual([
      { type: "done", ended: false, topic: "billing" },
      { type: "done", ended: false, topic: null },
    ]);
  });
});
