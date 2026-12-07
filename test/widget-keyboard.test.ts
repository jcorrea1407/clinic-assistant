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

describe("with the VirtualKeyboard API (Chromium)", () => {
  let keys: FakeKeyboard;
  const reopen = () => {
    widget.close();
    vi.advanceTimersByTime(CLOSE_FALLBACK_MS);
    widget.open();
    nextFrame();
  };

  beforeEach(() => {
    keys = new FakeKeyboard();
    Object.defineProperty(navigator, "virtualKeyboard", { value: keys, configurable: true });
    reopen();
  });

  afterEach(() => {
    delete (navigator as { virtualKeyboard?: unknown }).virtualKeyboard;
  });

  it("overlays the keyboard and sits the sheet on its top edge", () => {
    expect(keys.overlaysContent).toBe(true);
    // Overlaid, the visual viewport keeps its full height: the keyboard's top is the bottom.
    keys.show(500.5, 279.5);
    nextFrame();
    expect(placement()).toEqual({ top: "0px", height: "500.5px" });
    expect(dialog.classList.contains("covered")).toBe(true);
    // The Brave case: the visual viewport ends 50px above the keyboard. The keyboard still wins.
    vv.set({ height: 450.5 });
    nextFrame();
    expect(placement()).toEqual({ top: "0px", height: "500.5px" });
    // The keyboard goes away: back to the visual viewport.
    vv.set({ height: 780 });
    keys.show(0, 0);
    nextFrame();
    expect(placement()).toEqual({ top: "0px", height: "780px" });
    expect(dialog.classList.contains("covered")).toBe(false);
  });

  it("ends the sheet above a floating keyboard too, rather than letting it cover the message box", () => {
    keys.show(300, 220);
    nextFrame();
    expect(placement()).toEqual({ top: "0px", height: "300px" });
  });

  it("lets a floating keyboard high on the screen float over the header rather than squash the sheet", () => {
    keys.show(40, 220);
    nextFrame();
    expect(placement()).toEqual({ top: "0px", height: "780px" });
  });

  it("always uses a docked keyboard, even one that leaves little room (landscape)", () => {
    keys.show(120, 660);
    nextFrame();
    expect(placement()).toEqual({ top: "0px", height: "120px" });
  });

  it("never places the sheet's bottom below the layout viewport", () => {
    keys.boundingRect = new DOMRect(0, 900, 390, 280);
    keys.dispatchEvent(new Event("geometrychange"));
    nextFrame();
    expect(placement()).toEqual({ top: "0px", height: "780px" });
  });

  it("hands the keyboard back to the visual viewport while zoomed", () => {
    keys.show(500, 280);
    // Zoomed 2x and panned down 300px; the visual viewport shrinks for the keyboard again.
    vv.set({ height: 200, offsetTop: 300, scale: 2 });
    nextFrame();
    expect(keys.overlaysContent).toBe(false);
    // Measured a frame after the switch, once the browser has applied it.
    nextFrame();
    expect(placement()).toEqual({ top: "300px", height: "200px" });
    // Back to 1x: overlaid again, on the keyboard's top.
    vv.set({ height: 780, offsetTop: 0, scale: 1 });
    nextFrame();
    expect(keys.overlaysContent).toBe(true);
    nextFrame();
    expect(placement()).toEqual({ top: "0px", height: "500px" });
  });

  it("doesn't overlay the keyboard at all when the sheet opens on a zoomed page", () => {
    widget.close();
    vi.advanceTimersByTime(CLOSE_FALLBACK_MS);
    vv.set({ height: 390, offsetTop: 300, scale: 2 });
    const writes: boolean[] = [];
    let value = false;
    Object.defineProperty(keys, "overlaysContent", {
      get: () => value,
      set: (next: boolean) => writes.push((value = next)),
      configurable: true,
    });
    widget.open();
    nextFrame();
    nextFrame();
    expect(writes).toEqual([]);
  });

  it("converts the keyboard's top when the page overlays it itself while zoomed, capped by the visible bottom", () => {
    widget.close();
    vi.advanceTimersByTime(CLOSE_FALLBACK_MS);
    keys.overlaysContent = true;
    widget.open();
    // Zoomed 2x and panned down 300px: the window shows layout 300 to 690.
    vv.set({ height: 390, offsetTop: 300, scale: 2 });
    keys.show(500, 280);
    nextFrame();
    expect(keys.overlaysContent).toBe(true);
    expect(placement()).toEqual({ top: "300px", height: "250px" });
    vv.set({ height: 200 });
    nextFrame();
    expect(placement()).toEqual({ top: "300px", height: "200px" });
  });

  it("ignores a keyboard rect at the very top rather than shrinking the sheet to nothing", () => {
    keys.boundingRect = new DOMRect(0, 0, 390, 780);
    keys.dispatchEvent(new Event("geometrychange"));
    nextFrame();
    expect(placement()).toEqual({ top: "0px", height: "780px" });
  });

  it("gives the host page its own setting back on close", () => {
    widget.close();
    vi.advanceTimersByTime(CLOSE_FALLBACK_MS);
    expect(keys.overlaysContent).toBe(false);
    keys.overlaysContent = true;
    widget.open();
    nextFrame();
    widget.close();
    vi.advanceTimersByTime(CLOSE_FALLBACK_MS);
    expect(keys.overlaysContent).toBe(true);
    keys.show(500, 280);
    nextFrame();
    expect(placement()).toEqual({ top: "", height: "" });
  });

  it("leaves the setting to the host page once it changes it while the sheet is open", () => {
    keys.overlaysContent = false; // The host page turned it off itself.
    // The switch resizes the visual viewport; the widget doesn't take it back.
    vv.set({ height: 450 });
    nextFrame();
    nextFrame();
    expect(keys.overlaysContent).toBe(false);
    expect(placement()).toEqual({ top: "0px", height: "450px" });
    widget.close();
    vi.advanceTimersByTime(CLOSE_FALLBACK_MS);
    expect(keys.overlaysContent).toBe(false);
  });

  it("stops listening to the keyboard on close, even if the API object has gone", () => {
    delete (navigator as { virtualKeyboard?: unknown }).virtualKeyboard;
    widget.close();
    vi.advanceTimersByTime(CLOSE_FALLBACK_MS);
    const listening = vi.spyOn(window, "requestAnimationFrame");
    keys.show(500, 280);
    expect(listening).not.toHaveBeenCalled();
    listening.mockRestore();
  });
});

describe("without the VirtualKeyboard API (Safari, Firefox)", () => {
  it("keeps the visual-viewport placement", () => {
    expect((navigator as { virtualKeyboard?: unknown }).virtualKeyboard).toBeUndefined();
    widget.close();
    vi.advanceTimersByTime(CLOSE_FALLBACK_MS);
    widget.open();
    nextFrame();
    vv.set({ height: 450 });
    nextFrame();
    expect(placement()).toEqual({ top: "0px", height: "450px" });
  });
});
