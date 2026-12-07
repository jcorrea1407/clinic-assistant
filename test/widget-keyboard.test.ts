// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWidgetHandler } from "../src/widget/handler.js";
import type { WidgetConfig } from "../src/widget/types.js";
import { styles } from "../widget/styles.js";
import { AssistantWidget, CLOSE_FALLBACK_MS } from "../widget/ui.js";

const config: WidgetConfig = await (
  await createWidgetHandler().fetch(new Request("https://api.test/api/widget?client=upland"))
).json();

/** A visual viewport we can move, like a phone's when the keyboard opens. */
class FakeViewport extends EventTarget {
  width = 390;
  height = 780;
  offsetTop = 0;
  offsetLeft = 0;
  pageTop = 0;
  scale = 1;
  set(changes: Partial<Omit<FakeViewport, "set" | keyof EventTarget>>, type = "resize") {
    Object.assign(this, changes);
    this.dispatchEvent(new Event(type));
  }
}

let vv: FakeViewport;
let host: HTMLDivElement;
let widget: AssistantWidget;
let dialog: HTMLDialogElement;
const original = Object.getOwnPropertyDescriptor(window, "visualViewport");
const placement = () => ({
  top: dialog.style.getPropertyValue("--ca-vv-top"),
  height: dialog.style.getPropertyValue("--ca-vv-height"),
});
/** Viewport events apply on the next animation frame. */
const nextFrame = () => vi.advanceTimersToNextFrame();

beforeEach(() => {
  vi.useFakeTimers();
  (window as unknown as { happyDOM: { setViewport(v: object): void } }).happyDOM.setViewport({ width: 390, height: 780 });
  vv = new FakeViewport();
  Object.defineProperty(window, "visualViewport", { value: vv, configurable: true });
  // The layout viewport's height (happy-dom doesn't lay out, so it reports 0).
  Object.defineProperty(document.documentElement, "clientHeight", { value: 780, configurable: true });
  host = document.createElement("div");
  document.body.append(host);
  widget = new AssistantWidget(config, "https://api.test", host);
  dialog = host.shadowRoot!.querySelector("dialog")!;
  widget.open();
  nextFrame();
});

afterEach(() => {
  widget.close();
  vi.advanceTimersByTime(CLOSE_FALLBACK_MS);
  vi.useRealTimers();
  host.remove();
  delete (document.documentElement as { clientHeight?: number }).clientHeight;
  if (original) Object.defineProperty(window, "visualViewport", original);
  else delete (window as { visualViewport?: unknown }).visualViewport;
});

// happy-dom doesn't lay out, so these check the values the widget hands its
// CSS, and the CSS rule itself; the real placement is checked on a phone.
describe("the values that place the phone sheet", () => {
  it("are set from the visible area as soon as the sheet opens", () => {
    expect(dialog.classList.contains("sheet")).toBe(true);
    expect(dialog.classList.contains("fitted")).toBe(true);
    expect(placement()).toEqual({ top: "0px", height: "780px" });
  });

  it("follow the keyboard, unrounded, and drop the home-indicator padding", () => {
    vv.set({ height: 339.5, offsetTop: 20.5 });
    nextFrame();
    expect(placement()).toEqual({ top: "20.5px", height: "339.5px" });
    expect(dialog.classList.contains("covered")).toBe(true);
    vv.set({ height: 780, offsetTop: 0 });
    nextFrame();
    expect(dialog.classList.contains("covered")).toBe(false);
  });

  it("come from the visual viewport even when innerHeight says otherwise (the Galaxy S25 gap)", () => {
    (window as unknown as { happyDOM: { setViewport(v: object): void } }).happyDOM.setViewport({ width: 390, height: 836 });
    vv.set({ height: 448, offsetTop: 0 });
    nextFrame();
    expect(placement()).toEqual({ top: "0px", height: "448px" });
  });

  it("apply once per frame, and only vertically when zoomed", () => {
    vv.set({ width: 195, height: 390, offsetLeft: 120, offsetTop: 200, scale: 2 }, "scroll");
    vv.set({ offsetTop: 210 }, "scroll");
    expect(placement()).toEqual({ top: "0px", height: "780px" });
    nextFrame();
    expect(placement()).toEqual({ top: "210px", height: "390px" });
    expect(dialog.style.getPropertyValue("--ca-vv-left")).toBe("");
  });

  it("are cleared, with the scroll lock, when the sheet closes", () => {
    vv.set({ height: 340 });
    nextFrame();
    expect(document.documentElement.style.overflow).toBe("hidden");
    widget.close();
    vi.advanceTimersByTime(CLOSE_FALLBACK_MS);
    expect(dialog.open).toBe(false);
    expect(dialog.classList.contains("fitted")).toBe(false);
    expect(dialog.classList.contains("covered")).toBe(false);
    expect(placement()).toEqual({ top: "", height: "" });
    expect(document.documentElement.style.overflow).toBe("");
  });

  it("feed a CSS rule that puts the bottom edge on the visible bottom, within the design's cap", () => {
    const rule = styles.replace(/\s+/g, " ");
    expect(rule).toContain("dialog.sheet.fitted { --ca-sheet-height: min(720px, 85dvh, var(--ca-vv-height));");
    expect(rule).toContain("inset: calc(var(--ca-vv-top) + var(--ca-vv-height) - var(--ca-sheet-height)) 0 auto 0;");
  });
});

/** Chromium's VirtualKeyboard API, as Brave and Edge have it. */
class FakeKeyboard extends EventTarget {
  overlaysContent = false;
  boundingRect = new DOMRect(0, 0, 0, 0);
  show(top: number, height: number) {
    this.boundingRect = new DOMRect(0, top, 390, height);
    this.dispatchEvent(new Event("geometrychange"));
  }
}

describe("the keyboard trial flags (?ca-vk, ?ca-debug)", () => {
  let keys: FakeKeyboard;
  const reopen = (url: string) => {
    widget.close();
    vi.advanceTimersByTime(CLOSE_FALLBACK_MS);
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(url);
    widget.open();
    nextFrame();
  };

  beforeEach(() => {
    keys = new FakeKeyboard();
    Object.defineProperty(navigator, "virtualKeyboard", { value: keys, configurable: true });
  });

  afterEach(() => {
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL("https://site.test/");
    delete (navigator as { virtualKeyboard?: unknown }).virtualKeyboard;
  });

  it("leave the keyboard alone without ?ca-vk", () => {
    reopen("https://site.test/");
    keys.show(500, 280);
    nextFrame();
    expect(keys.overlaysContent).toBe(false);
    expect(placement()).toEqual({ top: "0px", height: "780px" });
  });

  it("with ?ca-vk, overlay the keyboard and sit the sheet on its top edge", () => {
    reopen("https://site.test/?ca-vk");
    expect(keys.overlaysContent).toBe(true);
    // Overlaid, the visual viewport keeps its full height: the keyboard's top is the bottom.
    keys.show(500.5, 279.5);
    nextFrame();
    expect(placement()).toEqual({ top: "0px", height: "500.5px" });
    // The Brave case: the visual viewport ends 50px above the keyboard. The keyboard still wins.
    vv.set({ height: 450.5 });
    nextFrame();
    expect(placement()).toEqual({ top: "0px", height: "500.5px" });
    expect(dialog.classList.contains("covered")).toBe(true);
    // The keyboard goes away: back to the visual viewport.
    vv.set({ height: 780 });
    keys.show(0, 0);
    nextFrame();
    expect(placement()).toEqual({ top: "0px", height: "780px" });
    expect(dialog.classList.contains("covered")).toBe(false);
  });

  it("with ?ca-vk, never place the sheet's bottom below the layout viewport", () => {
    reopen("https://site.test/?ca-vk");
    keys.show(900, 280);
    nextFrame();
    expect(placement()).toEqual({ top: "0px", height: "780px" });
  });

  it("without a flag, don't listen to the keyboard at all", () => {
    reopen("https://site.test/");
    const listening = vi.spyOn(window, "requestAnimationFrame");
    keys.show(500, 280);
    expect(listening).not.toHaveBeenCalled();
    listening.mockRestore();
  });

  it("with ?ca-vk, give the host page its own setting back on close", () => {
    keys.overlaysContent = true;
    reopen("https://site.test/?ca-vk");
    widget.close();
    vi.advanceTimersByTime(CLOSE_FALLBACK_MS);
    expect(keys.overlaysContent).toBe(true);
    keys.overlaysContent = false;
    widget.open();
    nextFrame();
    expect(keys.overlaysContent).toBe(true);
    widget.close();
    vi.advanceTimersByTime(CLOSE_FALLBACK_MS);
    expect(keys.overlaysContent).toBe(false);
    keys.show(500, 280);
    nextFrame();
    expect(placement()).toEqual({ top: "", height: "" });
  });

  it("with ?ca-vk on a zoomed view, convert the keyboard's top into the sheet's coordinates", () => {
    reopen("https://site.test/?ca-vk");
    // Zoomed 2x and panned down 300px: the window shows layout 300 to 690.
    vv.set({ height: 390, offsetTop: 300, scale: 2 });
    keys.show(500, 280);
    nextFrame();
    expect(placement()).toEqual({ top: "300px", height: "250px" });
    // Zoomed, the visible bottom still caps an unconfirmed keyboard rect.
    vv.set({ height: 200 });
    nextFrame();
    expect(placement()).toEqual({ top: "300px", height: "200px" });
    vv.set({ height: 390 });
    // A keyboard rect at the very top is ignored rather than shrinking the sheet to nothing.
    keys.show(0, 280);
    nextFrame();
    expect(placement()).toEqual({ top: "300px", height: "390px" });
  });

  it("with ?ca-vk, keep a value the host page set while the sheet was open", () => {
    reopen("https://site.test/?ca-vk");
    keys.overlaysContent = false; // The host page turned it off itself.
    widget.close();
    vi.advanceTimersByTime(CLOSE_FALLBACK_MS);
    expect(keys.overlaysContent).toBe(false);
  });

  it("stop listening to the keyboard on close, even if the API object has gone", () => {
    reopen("https://site.test/?ca-vk");
    delete (navigator as { virtualKeyboard?: unknown }).virtualKeyboard;
    widget.close();
    vi.advanceTimersByTime(CLOSE_FALLBACK_MS);
    const listening = vi.spyOn(window, "requestAnimationFrame");
    keys.show(500, 280);
    expect(listening).not.toHaveBeenCalled();
    listening.mockRestore();
  });

  it("with ?ca-vk and no API, keep the visual-viewport placement", () => {
    delete (navigator as { virtualKeyboard?: unknown }).virtualKeyboard;
    reopen("https://site.test/?ca-vk");
    vv.set({ height: 450 });
    nextFrame();
    expect(placement()).toEqual({ top: "0px", height: "450px" });
  });

  it("with ?ca-debug, show the numbers in the sheet while it's open", () => {
    const readout = () => dialog.querySelector(".debug");
    expect(readout()).toBeNull();
    reopen("https://site.test/?ca-debug&ca-vk");
    keys.show(500, 280);
    nextFrame();
    expect(readout()?.getAttribute("aria-hidden")).toBe("true");
    expect(readout()?.textContent).toContain("trial on · overlays true");
    expect(readout()?.textContent).toContain("keys top 500.0 · bottom 780.0 · h 280.0 · scale 1.0");
    expect(readout()?.textContent).toContain("placed bottom 500.0");
    widget.close();
    vi.advanceTimersByTime(CLOSE_FALLBACK_MS);
    expect(readout()).toBeNull();
  });
});
