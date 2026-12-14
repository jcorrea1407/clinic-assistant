import type { ClientConfigInput } from "../../src/config/schema.js";
import factSheet from "./fact-sheet.json" with { type: "json" };

// Upland is a made-up clinic, the concept case study for this product.
// Its facts come from the Webflow CMS (portfolio #82). fact-sheet.json is the
// fallback, a copy of the portfolio's docs/case-study-2/fact-sheet.json: keep the
// two identical, and refresh them from the CMS when it changes.

export default {
  id: "upland",
  name: "Upland Physio, Chiro & Massage",
  facts: {
    kind: "webflow",
    // Upland's collections on its Webflow site (portfolio docs/case-study-2).
    collections: {
      clinicFacts: "6b131bd2f89c435ee993019f",
      concerns: "6b1316c344965f56351a3645",
      practitioners: "6b131a0cb71d9dd85bfa261a",
      faq: "6b131bd3c472d1ff80f464dd",
      redFlagTriggers: "6b131bd5cb4a184c4fbac1cf",
    },
    tokenEnv: "WEBFLOW_TOKEN",
    fallback: factSheet,
  },
  // Placeholder until the demo inbox exists (portfolio #83).
  frontDeskInbox: "frontdesk@upland.example",
  widget: {
    allowedOrigins: ["https://upland-2f9f49.webflow.io"],
    title: "Ask Upland",
    intro:
      "Hi. I can answer questions about Upland: prices, hours, billing and who treats what. I can't give treatment advice.",
    suggestions: [
      "Which insurers do you bill directly?",
      "Who should I see for back pain?",
      "Do I need a doctor's referral?",
    ],
    placeholder: "Ask about prices, hours, billing…",
    launcherLabel: "Ask a question",
    sourceLabel: "From Upland's facts",
    // Desktop and tablet only: on phones (below 768px) the site's fixed Book/Ask bar
    // has the Ask button (portfolio plan, step 8).
    launcher: "desktop",
    emergency: [
      { label: "Call 911", detail: "Emergency", tel: "911" },
      { label: "Call 811", detail: "Health Link · nurses 24/7", tel: "811" },
    ],
    concept: {
      footer: "Concept: goes to a demo inbox",
      sentNote: "Upland isn't real, so this went to a demo inbox. Nobody will call you.",
    },
    // Upland's Brand variables in its Figma file ("Retreat, Spa Circuit", portfolio #77).
    theme: {
      colours: {
        ground: "#F3F2EE",
        panel: "#D9D8D3",
        field: "#2E2C2B",
        onField: "#F3F2EE",
        ink: "#24262A",
        meta: "#55575C",
        hairline: "#BDBAB2",
        accent: "#56603A",
        onAccent: "#FFFFFF",
      },
      fonts: { display: '"Spectral", Georgia, serif', body: '"Figtree", system-ui, sans-serif' },
      displayWeight: 300,
      radius: 0,
    },
  },
  // For the links in llms.txt (portfolio #75). Change url when Upland gets its own domain.
  site: {
    url: "https://upland-2f9f49.webflow.io",
    concernPath: "/concerns/",
    practitionerPath: "/practitioners/",
  },
  // Chosen by the model comparison (portfolio #76, eval/RESULTS.md). Needs OPENAI_API_KEY.
  // The privacy-chat fact names this provider: change it with this, in fact-sheet.json
  // and in the Webflow CMS (the live copy visitors see).
  model: { provider: "openai", id: "gpt-6.2-sol", effort: "low" },
} satisfies ClientConfigInput;
