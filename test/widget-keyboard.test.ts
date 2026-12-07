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
