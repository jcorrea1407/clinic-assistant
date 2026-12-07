import { createHandoffHandler } from "../src/handoff/handler.js";
import { clientFromJsonBody, withCors } from "../src/http/cors.js";

// POST /api/handoff. See src/handoff/handler.ts.
export default withCors(createHandoffHandler(), { methods: "POST", clientOf: clientFromJsonBody });
