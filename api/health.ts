import { getClients } from "../src/config/load.js";

// GET /api/health: proves every client config and fact sheet loads, and says
// which model each client uses and where its facts come from right now:
// "webflow" (the live CMS) or "bundled" (the copy in the deploy). For a
// Webflow client, "bundled" means the CMS can't be used; the logs say why.
// It never calls the model.

export default {
  async fetch(request: Request): Promise<Response> {
    if (request.method !== "GET") {
      return Response.json({ error: "Method not allowed" }, { status: 405, headers: { allow: "GET" } });
    }

    try {
      const clients = await getClients();
      return Response.json({
        ok: true,
        clients: clients.map(({ config, factsFrom }) => ({ id: config.id, model: config.model.id, facts: factsFrom })),
      });
    } catch (error) {
      console.error(error);
      return Response.json({ ok: false, error: "Client config failed validation" }, { status: 500 });
    }
  },
};
