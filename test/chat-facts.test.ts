import { describe, expect, it, vi } from "vitest";
import type { LoadedClient } from "../src/config/load.js";
import { fakeProvider } from "./fake-provider.js";

// The chat handler must follow the CMS: when getClients hands it a new facts
// object, the next turn's system prompt is built from it.

const state = vi.hoisted(() => ({ clients: [] as LoadedClient[] }));

vi.mock("../src/config/load.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/config/load.js")>();
  const [upland] = await actual.loadAllClients();
  state.clients = [upland!];
  return { ...actual, getClients: async () => state.clients };
});

const { createChatHandler } = await import("../src/chat/handler.js");

const ask = (chat: ReturnType<typeof createChatHandler>) =>
  chat
    .fetch(
      new Request("https://example.test/api/chat", {
        method: "POST",
        body: JSON.stringify({ client: "upland", messages: [{ role: "user", content: "Price?" }] }),
      }),
    )
    .then((r) => r.text());

describe("chat follows the facts", () => {
  it("rebuilds the system prompt when the facts change, and only then", async () => {
    const { provider, calls } = fakeProvider({});
    const makeProvider = vi.fn(() => provider);
    const chat = createChatHandler(makeProvider);

    await ask(chat);
    await ask(chat);
    const [first, second] = calls.stream.map((r) => r.system);
    expect(second).toBe(first);

    const client = state.clients[0]!;
    const price = client.facts.collections.clinicFacts.find((f) => f.slug === "price-physio-first")!;
    const edited = structuredClone(client.facts);
    edited.collections.clinicFacts.find((f) => f.slug === price.slug)!.value = "$999";
    state.clients = [{ ...client, facts: edited, factsFrom: "webflow" }];

    await ask(chat);
    const third = calls.stream.at(-1)!.system;
    expect(first).toContain(price.value);
    expect(third).toContain("$999");
    expect(third).not.toContain(`"value": "${price.value}"`);
    // The provider itself is kept.
    expect(makeProvider).toHaveBeenCalledTimes(1);
  });
});
