import type { ClientConfigInput } from "../../src/config/schema.js";
import factSheet from "./fact-sheet.json" with { type: "json" };

// Upland is a made-up clinic, the concept case study for this product.
// fact-sheet.json is a copy of the portfolio's docs/case-study-2/fact-sheet.json:
// keep the two identical and change them together. #82 replaces it with the live
// Webflow CMS.

export default {
  id: "upland",
  name: "Upland Physio, Chiro & Massage",
  facts: { kind: "local-json", data: factSheet },
  // Placeholder until the demo inbox exists (portfolio #83).
  frontDeskInbox: "frontdesk@upland.example",
  // Placeholder until Upland's brand is set in its Figma file.
  brandColour: "#2f6f5e",
  // Chosen by the model comparison (portfolio #76, eval/RESULTS.md). Needs OPENAI_API_KEY.
  model: { provider: "openai", id: "gpt-6.2-sol", effort: "low" },
} satisfies ClientConfigInput;
