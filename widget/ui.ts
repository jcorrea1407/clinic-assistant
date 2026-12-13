import type { PractitionerLink, WidgetConfig } from "../src/widget/types.js";
import { Conversation, MAX_LENGTH, toBlocks, topicName, type AssistantItem, type Item } from "./conversation.js";
import { deepActiveElement, h } from "./dom.js";
import { readEvents } from "./sse.js";
import { backdropStyles, DESKTOP_QUERY, styles, themeVariables } from "./styles.js";

export interface OpenOptions {
  /** Text to put in the message box. It isn't sent: the visitor reads it, edits it and presses send. */
  prefill?: string;
  /** Where focus goes back to on close. Defaults to whatever had focus when the widget opened. */
  opener?: Element | null;
}

type View = "chat" | "handoff" | "sent";

/** Longer than the longest transition, in case `transitionend` never fires (a hidden tab, reduced motion). */
export const CLOSE_FALLBACK_MS = 600;

/** Chromium's VirtualKeyboard API. TypeScript's DOM types don't have it yet. */
interface VirtualKeyboard extends EventTarget {
  overlaysContent: boolean;
  readonly boundingRect: DOMRectReadOnly;
}

const virtualKeyboard = (): VirtualKeyboard | undefined =>
  (navigator as Navigator & { virtualKeyboard?: VirtualKeyboard }).virtualKeyboard;

const isZoomed = (vv: VisualViewport): boolean => Math.abs(vv.scale - 1) > 0.01;

/**
 * The layout viewport's height. A page without a doctype reports its whole
 * content height on documentElement, and the viewport's on body instead.
 */
const layoutViewportHeight = (): number =>
  ((document.compatMode === "BackCompat" && document.body) || document.documentElement).clientHeight;

export class AssistantWidget {
  private readonly conversation = new Conversation();
  private readonly desktop = window.matchMedia(DESKTOP_QUERY);
  private view: View = "chat";
  /**
   * What a reply's own button opened the form with: that reply's question and
   * practitioner. Null when the footer link opened it, which uses the latest.
   */
  private handoffFrom: { question: string; practitioner: PractitionerLink | undefined } | null = null;
  private opener: Element | null = null;
  private closing: { timer: number; onEnd: (event: TransitionEvent) => void } | undefined;
  private request: AbortController | undefined;
  private previousOverflow: string | null = null;
  /** Opened with showModal() (the phone sheet). Tracked here: `:modal` needs Safari 15.6. */
  private modal = false;
  /** The node drawn for each conversation item, so streaming updates one node instead of redrawing the list. */
  private readonly nodes = new Map<Item, HTMLElement>();

  private readonly launcher: HTMLButtonElement;
  private readonly dialog: HTMLDialogElement;
  private readonly title: HTMLHeadingElement;
  private readonly subtitle: HTMLParagraphElement;
  private readonly body: HTMLDivElement;
  /** The chat view's content. Kept between views, so messages aren't redrawn (or re-animated) on the way back. */
  private readonly log: HTMLDivElement;
  private readonly intro: HTMLElement;
  private suggestionList: HTMLElement | undefined;
  private readonly footer: HTMLElement;
  private readonly composer: HTMLFormElement;
  private readonly input: HTMLTextAreaElement;
  private readonly send: HTMLButtonElement;
  private readonly links: HTMLDivElement;
  private readonly askLink: HTMLButtonElement;
  private readonly newChatLink: HTMLButtonElement;
  private readonly status: HTMLDivElement;
  private readonly alert: HTMLDivElement;

  constructor(
    private readonly config: WidgetConfig,
    private readonly api: string,
    host: HTMLElement,
  ) {
    // The host sits in the site's DOM, so site rules like `* { letter-spacing }`
    // reach it, and the shadow tree inherits from it. An inline !important reset
    // outranks any site rule. Custom properties survive `all`, so the theme goes on after.
    host.style.setProperty("all", "initial", "important");
    for (const [name, value] of Object.entries(themeVariables(config.theme))) host.style.setProperty(name, value);
    const root = host.attachShadow({ mode: "open" });

    this.launcher = h(
      "button",
      {
        type: "button",
        class: config.launcher === "desktop" ? "launcher desktop-only" : "launcher",
        "aria-haspopup": "dialog",
        "aria-expanded": "false",
        "aria-controls": "ca-dialog",
      },
      h("span", { class: "underline" }, config.launcherLabel),
    );
    this.launcher.addEventListener("click", () => (this.isOpen ? this.close() : this.open({ opener: this.launcher })));

    this.title = h("h2", { class: "title", id: "ca-title", tabindex: -1 });
    this.subtitle = h("p", { class: "micro", id: "ca-subtitle" });
    const close = h("button", { type: "button", class: "close" }, "Close ", h("span", { "aria-hidden": "true" }, "✕"));
    close.addEventListener("click", () => this.close());

    this.body = h("div", { class: "body" });
    this.log = h("div", { class: "body-inner" });
    this.intro = h("div", { class: "assistant" }, h("p", {}, config.intro));
    // An entrance plays once. Without this, moving a node (or coming back from
    // the handoff form) would play it again.
    this.body.addEventListener("animationend", (event) => {
      if (event.target instanceof Element) event.target.classList.remove("enter", "stagger");
    });

    this.input = h("textarea", {
      class: "field",
      rows: 1,
      maxlength: MAX_LENGTH,
      autocomplete: "off",
      enterkeyhint: "send",
      "aria-label": "Your question",
    });
    this.send = h("button", { type: "submit", class: "send", "aria-label": "Send" }, h("span", { "aria-hidden": "true" }, "→"));
    this.composer = h("form", { class: "composer" }, this.input, this.send);
    this.composer.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.ask(this.input.value);
    });
    this.input.addEventListener("keydown", (event) => {
      // Enter sends; Shift+Enter is a new line. Not while an input method is composing.
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        // Not requestSubmit(): Safari only has it from 16.
        void this.ask(this.input.value);
      }
    });

    this.askLink = h("button", { type: "button", class: "link" }, `${config.handoff.title} `, h("span", { "aria-hidden": "true" }, "→"));
    this.askLink.addEventListener("click", () => this.openHandoff(null));
    this.newChatLink = h("button", { type: "button", class: "link" }, "Start a new chat");
    this.newChatLink.addEventListener("click", () => this.startOver());
    this.links = h("div", { class: "links" }, this.askLink, config.concept ? h("p", { class: "micro" }, config.concept.footer) : "");
    this.footer = h("footer", {}, this.composer, this.links);

    this.status = h("div", { class: "sr-only", role: "status", "aria-live": "polite" });
    this.alert = h("div", { class: "sr-only", role: "alert" });

    this.dialog = h(
      "dialog",
      { id: "ca-dialog", "aria-labelledby": "ca-title", "aria-describedby": "ca-subtitle" },
      h("div", { class: "grabber", "aria-hidden": "true" }, h("span")),
      h("header", {}, h("div", { class: "titles" }, this.title, this.subtitle), close),
      this.body,
      this.footer,
      this.status,
      this.alert,
    );
    // Esc: the modal sheet gets `cancel`; the non-modal panel only gets the key.
    this.dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      this.close();
    });
    this.dialog.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !this.modal) {
        event.preventDefault();
        this.close();
      }
    });
    // The browser can close the dialog itself (Android's back gesture with no
    // user activation skips `cancel`). Tidy up the same way in that case.
    this.dialog.addEventListener("close", () => {
      if (this.dialog.open) return; // Reopened before this event arrived.
      this.stopClosing();
      this.dialog.classList.remove("shown");
      this.launcher.setAttribute("aria-expanded", "false");
      this.unlockScroll();
      this.trackKeyboard(false);
      this.restoreFocus();
    });
    // A click on the scrim lands on the dialog itself, outside its box.
    this.dialog.addEventListener("click", (event) => {
      if (event.target !== this.dialog) return;
      const r = this.dialog.getBoundingClientRect();
      const inside = event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom;
      if (!inside) this.close();
    });

    root.append(
      h("style", {}, styles + backdropStyles(config.theme)),
      this.config.launcher ? this.launcher : "",
      this.dialog,
    );
    this.desktop.addEventListener("change", () => this.switchLayout());
    this.render();
  }

  get isOpen(): boolean {
    return this.dialog.open && !this.closing;
  }

  open(options: OpenOptions = {}): void {
    if (this.closing) {
      // Reopened mid-close: turn around from where it is.
      this.stopClosing();
      this.dialog.classList.add("shown");
      this.launcher.setAttribute("aria-expanded", "true");
      this.opener = options.opener ?? this.opener;
    } else if (!this.dialog.open) {
      this.opener = options.opener ?? deepActiveElement();
      this.show();
    }

    if (options.prefill && !this.conversation.ended) {
      if (this.view !== "chat") this.goTo("chat");
      this.input.value = options.prefill.slice(0, MAX_LENGTH);
    }
    // On a phone, focusing the message box opens the keyboard over the sheet:
    // do it only when there's text to send. Otherwise focus the heading.
    if (this.view === "chat" && !this.conversation.ended && (options.prefill || this.desktop.matches)) {
      this.input.focus();
      const end = this.input.value.length;
      this.input.setSelectionRange(end, end);
    } else {
      this.title.focus();
    }
  }

  close(): void {
    if (!this.dialog.open || this.closing) return;
    this.dialog.classList.remove("shown");
    this.launcher.setAttribute("aria-expanded", "false");
    const finish = () => {
      this.stopClosing();
      this.hide();
      // Only now: while the sheet is still a modal, the page can't take focus.
      this.restoreFocus();
    };
    const onEnd = (event: TransitionEvent) => {
      if (event.target === this.dialog) finish();
    };
    this.dialog.addEventListener("transitionend", onEnd);
    this.closing = { timer: window.setTimeout(finish, CLOSE_FALLBACK_MS), onEnd };
  }

  // ---------- Opening and closing ----------

  private show(): void {
    const sheet = !this.desktop.matches;
    this.dialog.className = sheet ? "sheet" : "panel";
    // "desktop" has a launcher wherever the panel docks, so only false docks it lower.
    if (this.config.launcher === false) this.dialog.classList.add("no-launcher");
    this.modal = sheet;
    if (sheet) {
      this.dialog.showModal();
      this.lockScroll();
      this.trackKeyboard(true);
    } else {
      this.dialog.show();
    }
    this.launcher.setAttribute("aria-expanded", "true");
    // Lay out the closed position first, so adding `shown` transitions from it.
    void this.dialog.getBoundingClientRect();
    this.dialog.classList.add("shown");
    this.scrollToEnd();
  }

  private hide(): void {
    this.dialog.close();
    this.dialog.classList.remove("shown");
    this.unlockScroll();
    this.trackKeyboard(false);
  }

  private stopClosing(): void {
    if (!this.closing) return;
    window.clearTimeout(this.closing.timer);
    this.dialog.removeEventListener("transitionend", this.closing.onEnd);
    this.closing = undefined;
  }

  private restoreFocus(): void {
    const opener = this.opener;
    this.opener = null;
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
  }

  /** Crossing the breakpoint while open swaps sheet and panel at once, keeping the conversation. */
  private switchLayout(): void {
    if (!this.isOpen) return;
    const active = deepActiveElement();
    this.hide();
    this.show();
    if (active instanceof HTMLElement && this.dialog.contains(active)) active.focus();
  }

  private lockScroll(): void {
    const root = document.documentElement;
    this.previousOverflow = root.style.overflow;
    root.style.overflow = "hidden";
  }

  private unlockScroll(): void {
    if (this.previousOverflow === null) return;
    document.documentElement.style.overflow = this.previousOverflow;
    this.previousOverflow = null;
  }

  /**
   * Phones put the on-screen keyboard over the page without resizing it, which
   * would cover the message box. So while the sheet is open, its vertical
   * placement comes from the visible area (the visual viewport): the bottom
   * edge sits on the visible bottom, or on the keyboard's top edge where the
   * VirtualKeyboard API says where that is (below), and the CSS
   * (dialog.sheet.fitted) keeps the design's height cap, min(720px, 85dvh),
   * within what's visible.
   * Width stays 100%: following a zoomed view sideways would shrink the
   * sheet's layout to a sliver.
   *
   * Fixed and top-layer boxes are placed against the layout viewport, and
   * vv.offsetTop converts the visible area into those coordinates. Nothing
   * depends on window.innerHeight: a bottom offset worked out from it left a
   * gap above the keyboard on Android Chrome, where the address bar makes it
   * differ (Galaxy S25, 2026-12-07). Values stay unrounded, so the sheet meets
   * the keyboard exactly.
   */
  private frame = 0;
  /**
   * Chromium's VirtualKeyboard API, while the sheet is open. Brave and Edge on
   * Android end the visual viewport about a bottom toolbar's height above the
   * keyboard, which left a gap under the sheet. With overlaysContent the
   * keyboard covers the page instead, and the API says where its top edge is.
   * Measured on a Galaxy S25 (2026-12-07): flush in Brave, Chrome and Samsung
   * Internet. Edge reports the keyboard's top 54px too high (its full height,
   * measured up from the page's bottom rather than the screen's), so a gap
   * stays there, the same as without the API.
   */
  private keys: VirtualKeyboard | undefined;
  /** The host page's overlaysContent while the widget manages it; undefined once the page takes it back. */
  private hostOverlays: boolean | undefined;
  /** The value the widget last wrote, to tell the page's own changes apart. */
  private wrote: boolean | undefined;
  private readonly onViewport = () => {
    // Several resize/scroll events can arrive per frame while panning: apply once.
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      const vv = window.visualViewport;
      if (!vv || !this.dialog.open) return;
      const zoomed = isZoomed(vv);
      // A switch takes effect after this frame: measure in the next one.
      if (this.steerKeyboard(zoomed)) return this.onViewport();
      const layoutHeight = layoutViewportHeight();
      let bottom = vv.offsetTop + vv.height;
      // An overlaid keyboard leaves the visual viewport at full height, so its
      // top edge is the bottom instead, docked or floating: the message box is
      // never covered (a floating keyboard dragged high gives a short sheet).
      // The rect is assumed window-relative, so it's offset and scaled like the
      // sheet; if the page overlays the keyboard itself while zoomed, the
      // visible bottom caps it.
      const keys = this.keys?.overlaysContent ? this.keys.boundingRect : undefined;
      if (keys && keys.height > 0 && keys.top > 0) {
        const top = Math.min(vv.offsetTop + keys.top / vv.scale, layoutHeight);
        bottom = zoomed ? Math.min(bottom, top) : top;
      }
      this.dialog.style.setProperty("--ca-vv-top", `${vv.offsetTop}px`);
      this.dialog.style.setProperty("--ca-vv-height", `${Math.max(0, bottom - vv.offsetTop)}px`);
      this.dialog.classList.add("fitted");
      // Something (a keyboard) covers the bottom of the screen: the footer
      // doesn't need the home-indicator inset, which would show as a gap.
      this.dialog.classList.toggle("covered", bottom < layoutHeight - 1);
    });
  };

  /**
   * Overlays the keyboard at 1x. Zoomed, the rect's units weren't measured on
   * a phone, so the page's own setting applies and (unless the page overlays
   * it itself) the visual viewport shrinks for the keyboard, as without the
   * API. If the page changes the setting while the sheet is open, the widget
   * leaves it to the page from then on. Returns whether it switched.
   */
  private steerKeyboard(zoomed: boolean): boolean {
    if (!this.keys || this.hostOverlays === undefined) return false;
    if (this.keys.overlaysContent !== this.wrote) {
      this.hostOverlays = undefined;
      this.wrote = undefined;
      return false;
    }
    const overlay = zoomed ? this.hostOverlays : true;
    if (overlay === this.wrote) return false;
    this.keys.overlaysContent = overlay;
    this.wrote = overlay;
    return true;
  }

  private trackKeyboard(on: boolean): void {
    const vv = window.visualViewport;
    if (!vv) return;
    if (on) {
      // Kept, so teardown uses the object the listener was added to.
      this.keys ??= virtualKeyboard();
      if (this.keys && this.hostOverlays === undefined) {
        this.hostOverlays = this.keys.overlaysContent;
        this.wrote = this.hostOverlays;
        this.steerKeyboard(isZoomed(vv));
      }
      this.keys?.addEventListener("geometrychange", this.onViewport);
      vv.addEventListener("resize", this.onViewport);
      vv.addEventListener("scroll", this.onViewport);
      this.onViewport();
    } else {
      vv.removeEventListener("resize", this.onViewport);
      vv.removeEventListener("scroll", this.onViewport);
      this.keys?.removeEventListener("geometrychange", this.onViewport);
      // Only if it's still what the widget wrote. (A page that set the same
      // value itself while the sheet was open gets its earlier value back.)
      if (this.keys && this.hostOverlays !== undefined && this.keys.overlaysContent === this.wrote) {
        this.keys.overlaysContent = this.hostOverlays;
      }
      this.keys = undefined;
      this.hostOverlays = undefined;
      this.wrote = undefined;
      if (this.frame) cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.dialog.classList.remove("fitted", "covered");
      this.dialog.style.removeProperty("--ca-vv-top");
      this.dialog.style.removeProperty("--ca-vv-height");
    }
  }

  // ---------- Chat ----------

  /** `fromComposer`: the text came from the message box, so empty it. A suggestion leaves a draft alone. */
  private async ask(text: string, fromComposer = true): Promise<void> {
    if (!text.trim() || this.conversation.busy || this.conversation.ended) return;
    const { reply, messages } = this.conversation.ask(text);
    if (fromComposer) this.input.value = "";
    this.render();
    this.scrollToEnd(true);

    const request = new AbortController();
    this.request = request;
    try {
      const response = await fetch(`${this.api}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client: this.config.client, messages }),
        signal: request.signal,
      });
      if (!response.ok || !response.body) throw new Error(`Chat failed with ${response.status}`);
      for await (const event of readEvents(response.body)) {
        this.conversation.apply(reply, event);
        this.update(reply);
      }
      // The stream ended without `done`: the connection dropped mid-reply.
      if (reply.pending) this.conversation.endIncomplete(reply, this.config.errorText);
    } catch (error) {
      if (request.signal.aborted) return;
      console.error("[clinic-assistant]", error);
      this.conversation.fail(reply, this.config.errorText);
    } finally {
      if (this.request === request) this.request = undefined;
    }
    this.update(reply);
    if (this.view === "chat") this.render();
    this.announce(reply);
  }

  private startOver(): void {
    this.request?.abort();
    this.request = undefined;
    this.conversation.clear();
    this.nodes.clear();
    this.status.textContent = "";
    this.alert.textContent = "";
    this.render();
    if (this.desktop.matches) this.input.focus();
    else this.title.focus();
  }

  /** Reads a finished reply to screen readers once, rather than word by word as it streams. */
  private announce(reply: AssistantItem): void {
    if (reply.tier === "red-flag") {
      this.alert.textContent = reply.text;
      return;
    }
    const booking = reply.practitioners.length
      ? ` Booking options: ${reply.practitioners.map((p) => p.label).join("; ")}.`
      : reply.handoff && !reply.failed
        ? ` ${this.config.handoff.title} button below.`
        : "";
    this.status.textContent = `${reply.text}${booking}`;
  }

  // ---------- Drawing ----------

  private render(): void {
    switch (this.view) {
      case "chat":
        this.renderChat();
        break;
      case "handoff":
        this.renderHandoff();
        break;
      case "sent":
        this.renderSent();
        break;
    }
  }

  private renderChat(): void {
    this.title.textContent = this.config.title;
    this.subtitle.textContent = this.config.subtitle;
    this.footer.hidden = false;

    const { items, ended, busy } = this.conversation;
    const wanted: HTMLElement[] = [this.intro];
    if (items.length === 0 && this.config.suggestions.length > 0) {
      this.suggestionList ??= this.suggestions();
      wanted.push(this.suggestionList);
    }
    for (const item of items) {
      let node = this.nodes.get(item);
      if (!node) {
        node = item.kind === "visitor" ? this.visitorNode(item.text) : h("div", { class: "assistant" });
        if (item.kind === "assistant") this.fillReply(node, item);
        // The red flag appears at once; everything else fades in.
        if (!(item.kind === "assistant" && item.tier === "red-flag")) node.classList.add("enter");
        this.nodes.set(item, node);
      }
      wanted.push(node);
    }
    // Move only what changed, so nodes already on screen stay put.
    wanted.forEach((node, i) => {
      if (this.log.children[i] !== node) this.log.insertBefore(node, this.log.children[i] ?? null);
    });
    while (this.log.children.length > wanted.length) this.log.lastElementChild!.remove();
    if (this.body.firstElementChild !== this.log) this.body.replaceChildren(this.log);

    this.input.disabled = ended;
    this.input.placeholder = ended ? "This chat has ended" : this.config.placeholder;
    this.send.disabled = ended || busy;
    this.composer.toggleAttribute("data-ended", ended);
    // After a red flag, the buttons under earlier replies go too, as the footer link does.
    this.log.toggleAttribute("data-ended", ended);

    // Swap the footer link only when it changes, so a focused link keeps focus
    // when a reply finishes; when it does change, focus moves to its replacement.
    const [show, hide] = ended ? [this.newChatLink, this.askLink] : [this.askLink, this.newChatLink];
    if (hide.isConnected) {
      const hadFocus = deepActiveElement() === hide;
      hide.replaceWith(show);
      if (hadFocus) show.focus();
    }
  }

  private suggestions(): HTMLElement {
    const list = h("div", { class: "suggestions" }, h("p", { class: "caps", id: "ca-try" }, "Try asking"));
    for (const question of this.config.suggestions) {
      const row = h(
        "button",
        { type: "button", class: "row suggestion" },
        h("span", { class: "text" }, question),
        h("span", { class: "arrow", "aria-hidden": "true" }, "→"),
      );
      row.addEventListener("click", () => void this.ask(question, false));
      list.append(row);
    }
    return list;
  }

  private visitorNode(text: string): HTMLElement {
    return h("div", { class: "visitor" }, h("span", { class: "sr-only" }, "You: "), text);
  }

  /** Redraws one reply in place while it streams. */
  private update(reply: AssistantItem): void {
    const node = this.nodes.get(reply);
    if (!node) return;
    const wasRedFlag = node.classList.contains("red-flag-reply");
    const becameRedFlag = !wasRedFlag && reply.tier === "red-flag";
    // A red flag always shows, even if the visitor went to the handoff form meanwhile.
    if (becameRedFlag && this.view !== "chat") {
      this.goTo("chat");
      this.title.focus();
    }
    if (this.view !== "chat") {
      // The form is on screen: update the reply off-screen and leave the form where it is.
      this.fillReply(node, reply);
      return;
    }
    const follow = this.nearEnd();
    this.fillReply(node, reply);
    if (becameRedFlag) {
      node.classList.remove("enter");
      // Bring the whole urgent-care panel into view, starting at its top.
      this.body.scrollTop = Math.max(0, node.offsetTop - this.log.offsetTop);
    } else if (follow) {
      this.scrollToEnd(true);
    }
  }

  private fillReply(node: HTMLElement, reply: AssistantItem): void {
    node.replaceChildren();
    if (reply.tier === "red-flag" && !reply.failed) {
      node.classList.add("red-flag-reply");
      node.append(this.redFlag(reply.text));
      return;
    }
    if (reply.pending && !reply.text) {
      node.append(
        h("div", { class: "thinking" }, h("span", { class: "dot", "aria-hidden": "true" }), h("span", {}, "One moment…")),
      );
      return;
    }
    for (const block of toBlocks(reply.text)) {
      node.append(block.kind === "p" ? h("p", {}, block.text) : h("ul", {}, block.items.map((item) => h("li", {}, item))));
    }
    if (!reply.pending && !reply.failed && reply.topic) {
      node.append(h("p", { class: "source" }, `${this.config.sourceLabel} · ${topicName(reply.topic)}`));
    }
    if (!reply.pending && reply.practitioners.length > 0) {
      const rows = reply.practitioners.map((p, i) =>
        h(
          "div",
          { class: "row practitioner stagger", style: `--i: ${i}` },
          h("div", { class: "text" }, h("p", { class: "name" }, p.name), h("p", { class: "role" }, roleLine(p))),
          h(
            "a",
            { class: "book", href: p.bookingUrl, "aria-label": `Book with ${p.name}` },
            h("span", { class: "underline" }, "Book"),
          ),
        ),
      );
      const ask = h(
        "button",
        { type: "button", class: "link-body stagger", style: `--i: ${rows.length}` },
        `Not sure which? ${this.config.handoff.title} `,
        h("span", { "aria-hidden": "true" }, "→"),
      );
      ask.addEventListener("click", () =>
        this.openHandoff({
          question: this.conversation.questionFor(reply),
          practitioner: reply.practitioners.length === 1 ? reply.practitioners[0] : undefined,
        }),
      );
      node.append(h("div", { class: "practitioners" }, rows), ask);
    } else if (!reply.pending && !reply.failed && reply.handoff) {
      // The reply points here (src/chat/turn.ts, ASK_BUTTON), so the way on sits right under it.
      // Its own name: the footer link has the same label but sends the latest question.
      const ask = h(
        "button",
        { type: "button", class: "link-body stagger", style: "--i: 0", "aria-label": `${this.config.handoff.title} about this question` },
        `${this.config.handoff.title} `,
        h("span", { "aria-hidden": "true" }, "→"),
      );
      ask.addEventListener("click", () =>
        this.openHandoff({ question: this.conversation.questionFor(reply), practitioner: undefined }),
      );
      node.append(ask);
    }
  }

  private redFlag(text: string): HTMLElement {
    return h(
      "div",
      { class: "red-flag" },
      h("p", { class: "caps" }, "This may need urgent care"),
      h("p", {}, text),
      h(
        "div",
        {},
        this.config.emergency.map((line) =>
          h(
            "a",
            { class: "row call", href: `tel:${line.tel}` },
            h("span", { class: "text" }, h("span", { class: "label", style: "display:block" }, line.label), h("span", { class: "detail" }, line.detail)),
            h("span", { class: "arrow", "aria-hidden": "true" }, "→"),
          ),
        ),
      ),
    );
  }

  /** Whether the visitor is reading the end of the conversation, not something further up. */
  private nearEnd(): boolean {
    const b = this.body;
    return b.scrollHeight - b.scrollTop - b.clientHeight < 80;
  }

  private scrollToEnd(force = false): void {
    if (force || this.nearEnd()) this.body.scrollTop = this.body.scrollHeight;
  }

  private goTo(view: View): void {
    this.view = view;
    this.render();
    this.body.scrollTop = 0;
  }

  // ---------- Handoff ----------

  /** Opens the form for a reply's own button, or for the footer link (null). Never after a red flag. */
  private openHandoff(from: { question: string; practitioner: PractitionerLink | undefined } | null): void {
    if (this.conversation.ended) return;
    this.handoffFrom = from;
    this.goTo("handoff");
  }

  private renderHandoff(): void {
    const { handoff } = this.config;
    this.title.textContent = handoff.title;
    this.subtitle.textContent = handoff.subtitle;
    this.footer.hidden = true;

    const field = (id: string, label: string, control: HTMLInputElement | HTMLTextAreaElement) => {
      control.id = id;
      control.classList.add("field");
      return h("div", {}, h("label", { class: "name", for: id }, label), control, h("p", { class: "error", id: `${id}-error`, hidden: true }));
    };
    const question = h("textarea", { name: "question", required: true, maxlength: MAX_LENGTH, rows: 2 });
    question.value = this.handoffFrom?.question ?? this.conversation.lastQuestion;
    const name = h("input", { name: "name", type: "text", required: true, maxlength: 100, autocomplete: "name" });
    const contact = h("input", { name: "contact", type: "text", required: true, maxlength: 254, autocomplete: "email" });
    const time = h("input", { name: "preferredTime", type: "text", maxlength: 200, placeholder: "e.g. weekday mornings" });
    // The honeypot: hidden from people and screen readers, tempting to bots.
    // Named so autofill and password managers leave it alone (a filled trap
    // silently drops a real handoff). It's still sent to the server as `website`.
    const trap = h("input", {
      name: "ca_hp_field",
      type: "text",
      tabindex: -1,
      autocomplete: "off",
      "data-1p-ignore": true,
      "data-lpignore": "true",
      "data-bwignore": true,
      "data-form-type": "other",
    });

    const suggested = this.handoffFrom ? this.handoffFrom.practitioner : this.conversation.suggestedPractitioner;
    const consent = h("input", { type: "checkbox", id: "ca-consent" });
    const submit = h("button", { type: "submit", class: "submit", disabled: true }, "Send to the front desk");
    consent.addEventListener("change", () => (submit.disabled = !consent.checked));
    const failure = h("p", { class: "error", role: "alert", hidden: true });
    const back = h("button", { type: "button", class: "link" }, h("span", { "aria-hidden": "true" }, "← "), "Back to the chat");
    back.addEventListener("click", () => {
      this.goTo("chat");
      this.title.focus();
    });

    const form = h(
      "form",
      { class: "form", novalidate: true },
      field("ca-question", "Your question", question),
      field("ca-name", "Name", name),
      field("ca-contact", "Email or phone", contact),
      field("ca-time", "Preferred time (optional)", time),
      h("div", { "aria-hidden": "true", style: "position:absolute;left:-9999px" }, trap),
      suggested ? h("p", { class: "chip" }, `Suggested: ${suggested.label}`) : "",
      h("label", { class: "consent", for: "ca-consent" }, consent, h("span", {}, handoff.consent)),
      submit,
      failure,
      back,
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.submitHandoff({ form, question, name, contact, time, trap, consent, submit, failure }, suggested);
    });
    this.body.replaceChildren(form);
    window.setTimeout(() => (question.value ? name : question).focus(), 0);
  }

  private async submitHandoff(f: {
    form: HTMLFormElement;
    question: HTMLTextAreaElement;
    name: HTMLInputElement;
    contact: HTMLInputElement;
    time: HTMLInputElement;
    trap: HTMLInputElement;
    consent: HTMLInputElement;
    submit: HTMLButtonElement;
    failure: HTMLParagraphElement;
  }, suggested: PractitionerLink | undefined): Promise<void> {
    if (!f.consent.checked || f.submit.dataset.sending) return;
    const contact = f.contact.value.trim();
    const isEmail = contact.includes("@");
    const errors: [HTMLInputElement | HTMLTextAreaElement, string | null][] = [
      [f.question, f.question.value.trim() ? null : "Add your question."],
      [f.name, f.name.value.trim() ? null : "Add your name."],
      [f.contact, contactError(contact)],
    ];
    let first: HTMLElement | undefined;
    for (const [control, message] of errors) {
      const error = f.form.querySelector<HTMLElement>(`#${control.id}-error`)!;
      error.hidden = message === null;
      error.textContent = message ?? "";
      if (message) {
        control.setAttribute("aria-invalid", "true");
        control.setAttribute("aria-describedby", error.id);
        first ??= control;
      } else {
        control.removeAttribute("aria-invalid");
        control.removeAttribute("aria-describedby");
      }
    }
    if (first) {
      first.focus();
      return;
    }

    f.submit.dataset.sending = "1";
    f.submit.textContent = "Sending…";
    // Stay on the form until the answer is in, so it can't land on another view.
    const back = f.form.querySelector<HTMLButtonElement>("button.link");
    if (back) back.disabled = true;
    f.failure.hidden = true;
    try {
      const response = await fetch(`${this.api}/api/handoff`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client: this.config.client,
          consent: true,
          question: f.question.value,
          name: f.name.value,
          email: isEmail ? contact : undefined,
          phone: isEmail ? undefined : contact,
          preferredTime: f.time.value,
          practitioner: suggested?.slug,
          website: f.trap.value,
        }),
      });
      if (response.ok) {
        // Closed and reopened meanwhile: the form is still the view, so show Sent.
        if (this.body.contains(f.form)) {
          this.goTo("sent");
          this.title.focus();
        }
        return;
      }
      // A 400 means the server didn't accept something the visitor typed: say
      // so, rather than suggesting the service is down.
      f.failure.textContent = response.status === 400 ? INVALID_FORM : this.config.handoff.failed;
    } catch (error) {
      console.error("[clinic-assistant]", error);
      f.failure.textContent = this.config.handoff.failed;
    }
    f.failure.hidden = false;
    f.submit.textContent = "Send to the front desk";
    delete f.submit.dataset.sending;
    if (back) back.disabled = false;
  }

  private renderSent(): void {
    const { handoff, concept } = this.config;
    this.title.textContent = handoff.title;
    this.subtitle.textContent = handoff.subtitle;
    this.footer.hidden = true;

    const back = h("button", { type: "button", class: "link", style: "align-self:flex-start" }, h("span", { "aria-hidden": "true" }, "← "), "Back to the chat");
    back.addEventListener("click", () => {
      this.goTo("chat");
      this.title.focus();
    });
    this.body.replaceChildren(
      h("p", { class: "sent-title enter" }, "Sent."),
      h("p", { class: "lead" }, handoff.sentBody),
      concept ? h("div", { class: "note" }, h("p", { class: "caps" }, "Concept site"), h("p", {}, concept.sentNote)) : "",
      back,
    );
    this.status.textContent = `Sent. ${handoff.sentBody}`;
  }
}

const INVALID_FORM = "The front desk couldn't accept that. Check your email or phone number and try again.";

/**
 * Zod's email pattern (`z.regexes.email`), which the server checks with. Copied
 * rather than imported to keep zod out of widget.js; a test keeps the two equal.
 */
export const EMAIL = /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;

/** Mirrors the server's checks (src/handoff/schema.ts), so the visitor hears about a typo before sending. */
export function contactError(value: string): string | null {
  if (!value) return "Add an email or a phone number, so the front desk can reply.";
  if (value.includes("@")) {
    return EMAIL.test(value) && value.length <= 254 ? null : "That email doesn't look right.";
  }
  const digits = value.match(/\d/g)?.length ?? 0;
  return /^[+()\d\s.-]+$/.test(value) && digits >= 7 && value.length <= 30
    ? null
    : "Enter an email, or a phone number with at least 7 digits.";
}

/** "Chiropractor · first visit $130 · 45 min", as in Figma's routing state. */
export function roleLine(p: PractitionerLink): string {
  return p.firstVisit ? `${p.title} · first visit ${p.firstVisit.price} · ${p.firstVisit.minutes} min` : p.title;
}
