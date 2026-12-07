import { clientFromQuery, withCors } from "../src/http/cors.js";
import { createWidgetHandler } from "../src/widget/handler.js";

// GET /api/widget?client=<id>. See src/widget/handler.ts.
export default withCors(createWidgetHandler(), { methods: "GET", clientOf: clientFromQuery });
