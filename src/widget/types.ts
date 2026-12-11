import type { WidgetSettings } from "../config/schema.js";

// What GET /api/widget sends the browser. The widget bundle imports these
// types only, so no server code ends up in widget.js.

export type { ChatEvent, PractitionerLink, Tier } from "../chat/turn.js";

export interface WidgetConfig {
  client: string;
  /** The full clinic name, e.g. "Upland Physio, Chiro & Massage". */
  clinicName: string;
  title: string;
  /** Under the title: what the answers come from. */
  subtitle: string;
  intro: string;
  suggestions: string[];
  placeholder: string;
  launcherLabel: string;
  /** e.g. "From Upland's facts"; the widget adds " · <topic>" under a fact answer. */
  sourceLabel: string;
  launcher: WidgetSettings["launcher"];
  /** Shown when a request fails before the server could answer. */
  errorText: string;
  emergency: WidgetSettings["emergency"];
  /** Words around the front-desk handoff, from the same copy the server emails with. */
  handoff: {
    title: string;
    subtitle: string;
    consent: string;
    sentBody: string;
    failed: string;
  };
  concept: WidgetSettings["concept"];
  theme: WidgetSettings["theme"];
}
