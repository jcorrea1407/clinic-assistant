import { describe, expect, it, vi } from "vitest";
import upland from "../clients/upland/config.js";
import { ConfigError, loadAllClients, loadClient } from "../src/config/load.js";

const config = (overrides: Record<string, unknown> = {}) => ({ ...structuredClone(upland), ...overrides });

describe("client config", () => {
  it("loads every registered client", async () => {
    const clients = await loadAllClients();
    expect(clients.map((c) => c.config.id)).toEqual(["upland"]);
    expect(clients[0]!.config.model).toEqual({ provider: "openai", id: "gpt-6.2-sol", effort: "low" });
  });

  it("names Upland's model provider in its privacy-chat fact", async () => {
    const [client] = await loadAllClients();
    const names: Record<string, string> = { openai: "OpenAI", anthropic: "Anthropic" };
    const chat = upland.facts.fallback.collections.clinicFacts.find((f) => f.slug === "privacy-chat")!;
    const provider = names[client!.config.model.provider];
    expect(provider, "add the provider's name to this test").toBeDefined();
    expect(chat.value).toContain(provider);
  });

  it("rejects a malformed front-desk inbox and names the client", async () => {
    await expect(loadClient(config({ frontDeskInbox: "front desk" }))).rejects.toThrow(
      /Config for upland is invalid:[\s\S]*frontDeskInbox/,
    );
  });

  const widget = (overrides: Record<string, unknown>) => ({ ...structuredClone(upland.widget), ...overrides });
  const theme = (overrides: Record<string, unknown>) => ({ ...structuredClone(upland.widget.theme), ...overrides });

  it("rejects a theme colour that isn't #rrggbb", async () => {
    const colours = { ...upland.widget.theme.colours, accent: "green" };
    await expect(loadClient(config({ widget: widget({ theme: theme({ colours }) }) }))).rejects.toThrow(
      /Config for upland is invalid:[\s\S]*accent/,
    );
  });

  it("rejects a font list that could break out of the widget's stylesheet", async () => {
    const fonts = { display: "Spectral; } body { display: none", body: "Figtree" };
    await expect(loadClient(config({ widget: widget({ theme: theme({ fonts }) }) }))).rejects.toThrow(ConfigError);
  });

  it.each(["https://upland.webflow.io/", "https://upland.webflow.io/home", "upland.webflow.io", "ftp://upland.io"])(
    "rejects %s as an allowed origin",
    async (bad) => {
      await expect(loadClient(config({ widget: widget({ allowedOrigins: [bad] }) }))).rejects.toThrow(
        /allowedOrigins/,
      );
    },
  );

  it.each([true, false, "desktop"])("accepts launcher: %s", async (launcher) => {
    const { config: loaded } = await loadClient(config({ widget: widget({ launcher }) }));
    expect(loaded.widget.launcher).toBe(launcher);
  });

  it("rejects a launcher setting other than true, false or desktop", async () => {
    await expect(loadClient(config({ widget: widget({ launcher: "phone" }) }))).rejects.toThrow(
      /Config for upland is invalid:[\s\S]*launcher/,
    );
  });

  it("rejects an emergency number that isn't digits", async () => {
    const emergency = [{ label: "Call 911", detail: "Emergency", tel: "9-1-1" }];
    await expect(loadClient(config({ widget: widget({ emergency }) }))).rejects.toThrow(ConfigError);
  });

  it("rejects an unknown model provider", async () => {
    const model = { provider: "mistral", id: "mistral-large", effort: "low" };
    await expect(loadClient(config({ model }))).rejects.toThrow(ConfigError);
  });

  it("accepts an OpenAI model", async () => {
    const model = { provider: "openai", id: "gpt-6.2-sol", effort: "low" };
    await expect(loadClient(config({ model }))).resolves.toMatchObject({ config: { model } });
  });

  it("reports a bad fact sheet as that client's error", async () => {
    const facts = { kind: "local-json", data: { meta: { clinic: "X" }, collections: {} } };
    await expect(loadClient(config({ facts }))).rejects.toThrow("Fact sheet for upland is invalid");
  });

  it("rejects a Webflow collection ID that isn't 24 hex characters", async () => {
    const facts = { ...structuredClone(upland.facts), collections: { ...upland.facts.collections, faq: "faq" } };
    await expect(loadClient(config({ facts }))).rejects.toThrow(/Config for upland is invalid:[\s\S]*faq/);
  });

  it("checks a Webflow client's bundled fallback sheet, without calling Webflow", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      await expect(loadClient(config())).resolves.toMatchObject({ factsFrom: "bundled" });
      const facts = { ...structuredClone(upland.facts), fallback: { meta: { clinic: "X" }, collections: {} } };
      await expect(loadClient(config({ facts }))).rejects.toThrow("Fact sheet for upland is invalid");
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });

  it("rejects two clients with the same id", async () => {
    await expect(loadAllClients([config(), config()])).rejects.toThrow('Two clients share the id "upland"');
  });

  it("reports every broken client, not just the first", async () => {
    const error = await loadAllClients([
      config({ id: "a", model: { provider: "x" } }),
      config({ id: "b", frontDeskInbox: "x" }),
    ]).catch((e: Error) => e);
    expect(String(error)).toContain("Config for a");
    expect(String(error)).toContain("Config for b");
  });
});
