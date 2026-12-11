import { describe, expect, it } from "vitest";
import upland from "../clients/upland/config.js";
import { consentLine } from "../src/handoff/copy.js";
import { clientFromJsonBody, clientFromQuery, withCors } from "../src/http/cors.js";
import { createWidgetHandler } from "../src/widget/handler.js";

const staging = upland.widget.allowedOrigins[0]!;
const api = "https://assistant.example.test";

describe("GET /api/widget", () => {
  const widget = createWidgetHandler();

  it("returns the client's widget settings and the handoff wording", async () => {
    const response = await widget.fetch(new Request(`${api}/api/widget?client=upland`));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("max-age");
    const config = await response.json();
    expect(config).toMatchObject({
      client: "upland",
      title: "Ask Upland",
      launcher: "desktop",
      handoff: { title: "Ask the front desk", consent: consentLine(upland.name) },
      theme: { colours: { accent: "#56603A" } },
    });
    expect(config.errorText).toContain("call 911");
    expect(config.errorText).toContain("403-555-0142");
  });

  it("never sends the front-desk inbox, the model or the origins list", async () => {
    const text = await (await widget.fetch(new Request(`${api}/api/widget?client=upland`))).text();
    expect(text).not.toContain(upland.frontDeskInbox);
    expect(text).not.toContain("gpt-");
    expect(text).not.toContain("allowedOrigins");
  });

  it("answers 400 without a client and 404 for an unknown one", async () => {
    expect((await widget.fetch(new Request(`${api}/api/widget`))).status).toBe(400);
    expect((await widget.fetch(new Request(`${api}/api/widget?client=nope`))).status).toBe(404);
  });
});

describe("CORS", () => {
  const echo = {
    async fetch(request: Request) {
      return Response.json({ method: request.method, body: request.method === "POST" ? await request.json() : null });
    },
  };
  const post = withCors(echo, { methods: "POST", clientOf: clientFromJsonBody });
  const get = withCors(echo, { methods: "GET", clientOf: clientFromQuery });
  const postFrom = (origin: string | null, body: unknown = { client: "upland" }) =>
    new Request(`${api}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
      body: JSON.stringify(body),
    });

  it("lets a configured site through and still hands the handler the body", async () => {
    const response = await post.fetch(postFrom(staging));
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(staging);
    expect(response.headers.get("vary")).toBe("Origin");
    expect(await response.json()).toEqual({ method: "POST", body: { client: "upland" } });
  });

  it("refuses another site, and a configured site asking for another client", async () => {
    expect((await post.fetch(postFrom("https://evil.example"))).status).toBe(403);
    expect((await post.fetch(postFrom(staging, { client: "other" }))).status).toBe(403);
    expect((await post.fetch(postFrom("null"))).status).toBe(403);
  });

  it("passes same-origin requests and requests with no Origin (not from a browser)", async () => {
    const same = await post.fetch(postFrom(api));
    expect(same.status).toBe(200);
    expect(same.headers.get("access-control-allow-origin")).toBeNull();
    expect(same.headers.get("vary")).toBe("Origin");
    expect((await post.fetch(postFrom(null))).status).toBe(200);
  });

  it("answers a preflight from a configured site only", async () => {
    const preflight = (origin: string) =>
      post.fetch(
        new Request(`${api}/api/chat`, {
          method: "OPTIONS",
          headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type" },
        }),
      );
    const ok = await preflight(staging);
    expect(ok.status).toBe(204);
    expect(ok.headers.get("access-control-allow-methods")).toBe("POST");
    expect(ok.headers.get("access-control-allow-headers")).toBe("content-type");
    expect((await preflight("https://evil.example")).status).toBe(403);
  });

  it("checks a GET's client from the query string", async () => {
    const from = (url: string) => get.fetch(new Request(url, { headers: { origin: staging } }));
    expect((await from(`${api}/api/widget?client=upland`)).status).toBe(200);
    expect((await from(`${api}/api/widget?client=other`)).status).toBe(403);
  });
});
