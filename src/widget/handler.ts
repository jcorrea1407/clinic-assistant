import { getClients } from "../config/load.js";
import { widgetConfig } from "./config.js";

// GET /api/widget?client=upland
// The widget's settings and wording. Never calls the model.

export function createWidgetHandler() {
  return {
    async fetch(request: Request): Promise<Response> {
      if (request.method !== "GET") {
        return Response.json({ error: "Method not allowed" }, { status: 405, headers: { allow: "GET" } });
      }

      const id = new URL(request.url).searchParams.get("client");
      if (!id) return Response.json({ error: "Add ?client=<id>" }, { status: 400 });

      let client;
      try {
        client = (await getClients()).find((c) => c.config.id === id);
      } catch (error) {
        console.error(error);
        return Response.json({ error: "Client config failed validation" }, { status: 500 });
      }
      if (!client) return Response.json({ error: "Unknown client" }, { status: 404 });

      return Response.json(widgetConfig(client), {
        // Short, so a config change reaches visitors within minutes.
        headers: { "cache-control": "public, max-age=300" },
      });
    },
  };
}
