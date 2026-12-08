import { failureText } from "../chat/turn.js";
import type { LoadedClient } from "../config/load.js";
import { clinicFact } from "../facts/labels.js";
import { askButtonLabel, confirmationBody, consentLine, replyTime, sendFailed } from "../handoff/copy.js";
import type { WidgetConfig } from "./types.js";

/** Everything the widget shows that isn't the conversation itself. */
export function widgetConfig({ config, facts }: LoadedClient): WidgetConfig {
  const { widget } = config;
  return {
    client: config.id,
    clinicName: config.name,
    title: widget.title,
    subtitle: "Answers from the clinic's own facts. Not treatment advice.",
    intro: widget.intro,
    suggestions: widget.suggestions,
    placeholder: widget.placeholder,
    launcherLabel: widget.launcherLabel,
    sourceLabel: widget.sourceLabel,
    launcher: widget.launcher,
    // The fact sheet schema guarantees a phone number.
    errorText: failureText(clinicFact(facts, "phone") ?? ""),
    emergency: widget.emergency,
    handoff: {
      title: askButtonLabel,
      subtitle: replyTime(facts),
      consent: consentLine(config.name),
      sentBody: confirmationBody(facts),
      failed: sendFailed(facts),
    },
    concept: widget.concept,
    theme: widget.theme,
  };
}
