import { getClients } from "../config/load.js";

// The widget runs on each client's own site, so the API answers cross-origin
// requests from the origins in that client's config. A browser's preflight
// carries no body, so it can't say which client it's for: any configured
// origin passes it, and the real request is then checked against its client.
//
// This only stops other sites' pages from using the API in a browser. Anything
// outside a browser can send any Origin, so it isn't access control.

export interface Handler {
  fetch(request: Request): Promise<Response>;
}

/** Origins any client allows. */
async function allOrigins(): Promise<Set<string>> {
  const clients = await getClients();
  return new Set(clients.flatMap((c) => c.config.widget.allowedOrigins));
}

/** The origins one client allows, or undefined for an unknown client. */
export async function originsFor(clientId: string): Promise<string[] | undefined> {
  const client = (await getClients()).find((c) => c.config.id === clientId);
  return client?.config.widget.allowedOrigins;
}

function sameOrigin(request: Request, origin: string): boolean {
  return new URL(request.url).origin === origin;
}

function corsHeaders(origin: string, methods: string): Record<string, string> {
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": methods,
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "600",
    vary: "Origin",
  };
}

/**
 * Wraps a handler with CORS. `clientOf` reads the client id from the request
 * (a cloned request, so the handler can still read the body); a request whose
 * Origin isn't allowed for that client gets a 403 before the handler runs.
 * Requests without an Origin header (not from a browser) pass through.
 */
export function withCors(
  handler: Handler,
  options: { methods: string; clientOf: (request: Request) => Promise<string | undefined> },
): Handler {
  return {
    async fetch(request: Request): Promise<Response> {
      const origin = request.headers.get("origin");
      // "null" is what a sandboxed or file:// page sends; it never matches a configured origin.
      const crossOrigin = origin !== null && !sameOrigin(request, origin);

      if (request.method === "OPTIONS") {
        let allowed = false;
        try {
          allowed = origin !== null && crossOrigin && (await allOrigins()).has(origin);
        } catch (error) {
          console.error(error);
        }
        if (!allowed || origin === null) return new Response(null, { status: 403 });
        return new Response(null, { status: 204, headers: corsHeaders(origin, options.methods) });
      }

      // Every answer varies by Origin, so a cache never hands a site a copy without its CORS header.
      if (origin === null || !crossOrigin) return withHeaders(await handler.fetch(request), { vary: "Origin" });

      let allowed = false;
      try {
        const client = await options.clientOf(request.clone());
        allowed = client !== undefined && ((await originsFor(client)) ?? []).includes(origin);
      } catch (error) {
        console.error(error);
      }
      if (!allowed) return Response.json({ error: "Origin not allowed" }, { status: 403, headers: { vary: "Origin" } });

      return withHeaders(await handler.fetch(request), corsHeaders(origin, options.methods));
    },
  };
}

function withHeaders(response: Response, extra: Record<string, string>): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(extra)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** Reads `client` from a JSON body. Undefined if the body isn't JSON or has no client. */
export async function clientFromJsonBody(request: Request): Promise<string | undefined> {
  try {
    const json: unknown = await request.json();
    if (json && typeof json === "object" && "client" in json && typeof json.client === "string") return json.client;
  } catch {
    // Not JSON: the handler answers 400 if the origin is allowed.
  }
  return undefined;
}

/** Reads `?client=` from the URL. */
export async function clientFromQuery(request: Request): Promise<string | undefined> {
  return new URL(request.url).searchParams.get("client") ?? undefined;
}
