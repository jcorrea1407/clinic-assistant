import type { WidgetConfig } from "../src/widget/types.js";
import { leaveModal, openModalAround } from "./dom.js";
import { AssistantWidget, type OpenOptions } from "./ui.js";

// The embed:
//
//   <script src="https://<api host>/widget.js" data-client="upland" defer></script>
//
// Any element with `data-assistant-open` opens the widget when clicked, and
// `data-assistant-prefill="…"` puts that text in the message box. A trigger
// inside a modal dialog (a site's menu) closes that dialog first. Scripts can
// call `window.ClinicAssistant.open({ prefill })` and `.close()`.

interface ClinicAssistantApi {
  open(options?: { prefill?: string }): void;
  close(): void;
}

declare global {
  interface Window {
    ClinicAssistant?: ClinicAssistantApi;
  }
}

function boot(script: HTMLScriptElement): void {
  if (window.ClinicAssistant) return; // The script was included twice.

  const client = script.dataset.client;
  if (!client) {
    console.error("[clinic-assistant] Add data-client to the widget's script tag.");
    return;
  }
  // The API lives wherever widget.js was loaded from, unless data-api says otherwise.
  const api = (script.dataset.api ?? new URL(script.src).origin).replace(/\/$/, "");

  let widget: AssistantWidget | undefined;
  /** An open() that came before the widget was ready: the last one wins. A click keeps its trigger. */
  let queued: (OpenOptions & { trigger?: Element }) | undefined;

  window.ClinicAssistant = {
    open(options = {}) {
      const opts = { prefill: options.prefill, opener: document.activeElement };
      if (widget) widget.open(opts);
      else queued = opts;
    },
    close() {
      queued = undefined;
      widget?.close();
    },
  };

  const onClick = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || !(event.target instanceof Element)) return;
    // Ctrl/Cmd/Shift/Alt-click keeps the browser's meaning (a new tab, a download).
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const trigger = event.target.closest("[data-assistant-open]");
    if (!trigger) return;
    // Before the widget is ready, a trigger that goes somewhere real is left to
    // do that, so a slow or failed load never swallows the click. Only "#" links
    // (and non-links) wait for the widget.
    const href = trigger.getAttribute("href");
    if (!widget && href && !href.startsWith("#")) return;
    event.preventDefault();
    const prefill = trigger.getAttribute("data-assistant-prefill") ?? undefined;
    if (widget) {
      widget.open({ prefill, opener: leaveModal(trigger) });
      return;
    }
    // Before it's ready, the site's menu stays open, so a failed load closes nothing.
    // If the visitor closes the menu while waiting, they've moved on: drop the open.
    const pending = { prefill, trigger };
    queued = pending;
    openModalAround(trigger)?.addEventListener(
      "close",
      () => {
        if (queued === pending) queued = undefined;
      },
      { once: true },
    );
  };
  // Listening before the widget is ready, so an early click opens it once it is.
  document.addEventListener("click", onClick);

  void (async () => {
    try {
      const response = await fetch(`${api}/api/widget?client=${encodeURIComponent(client)}`);
      if (!response.ok) throw new Error(`Widget config failed with ${response.status}`);
      const config = (await response.json()) as WidgetConfig;
      const host = document.createElement("div");
      host.id = "clinic-assistant";
      document.body.append(host);
      widget = new AssistantWidget(config, api, host);
      if (queued?.trigger) widget.open({ prefill: queued.prefill, opener: leaveModal(queued.trigger) });
      else if (queued) widget.open(queued);
      queued = undefined;
    } catch (error) {
      console.error("[clinic-assistant] The assistant couldn't load.", error);
      // Give the page its links back: a trigger then does whatever its href does.
      document.removeEventListener("click", onClick);
      // Keep the API, as no-ops, so a site script calling it doesn't throw.
      window.ClinicAssistant = { open() {}, close() {} };
      queued = undefined;
    }
  })();
}

const script = document.currentScript;
if (script instanceof HTMLScriptElement) {
  if (document.body) boot(script);
  else document.addEventListener("DOMContentLoaded", () => boot(script), { once: true });
} else {
  console.error("[clinic-assistant] Load widget.js with a plain <script> tag, not as a module.");
}
