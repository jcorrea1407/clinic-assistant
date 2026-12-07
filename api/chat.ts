import { createChatHandler } from "../src/chat/handler.js";
import { clientFromJsonBody, withCors } from "../src/http/cors.js";

// POST /api/chat. See src/chat/handler.ts for the request and response shape.
export default withCors(createChatHandler(), { methods: "POST", clientOf: clientFromJsonBody });
