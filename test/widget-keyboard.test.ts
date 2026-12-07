// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWidgetHandler } from "../src/widget/handler.js";
import type { WidgetConfig } from "../src/widget/types.js";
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
const vars = () =>
  Object.fromEntries(
    ["--ca-vv-top", "--ca-vv-left", "--ca-vv-width", "--ca-vv-height"].map((name) => [
      name,
      dialog.style.getPropertyValue(name),
    ]),
  );

beforeEach(() => {
  vi.useFakeTimers();
  (window as unknown as { happyDOM: { setViewport(v: object): void } }).happyDOM.setViewport({ width: 390, height: 780 });
  vv = new FakeViewport();
  Object.defineProperty(window, "visualViewport", { value: vv, configurable: true });
  host = document.createElement("div");
  document.body.append(host);
  widget = new AssistantWidget(config, "https://api.test", host);
  dialog = host.shadowRoot!.querySelector("dialog")!;
  widget.open();
});

afterEach(() => {
  widget.close();
  vi.advanceTimersByTime(CLOSE_FALLBACK_MS);
  vi.useRealTimers();
  host.remove();
  if (original) Object.defineProperty(window, "visualViewport", original);
  else delete (window as { visualViewport?: unknown }).visualViewport;
});

describe("the phone sheet and the visible area", () => {
  it("is placed from the visible area as soon as it opens", () => {
    expect(dialog.classList.contains("sheet")).toBe(true);
    expect(dialog.classList.contains("fitted")).toBe(true);
    expect(vars()).toEqual({ "--ca-vv-top": "0px", "--ca-vv-left": "0px", "--ca-vv-width": "390px", "--ca-vv-height": "780px" });
  });

  it("follows the keyboard with unrounded values", () => {
    vv.set({ height: 339.5, offsetTop: 20.5 });
    expect(vars()).toMatchObject({ "--ca-vv-top": "20.5px", "--ca-vv-height": "339.5px" });
  });

  it("uses only the visual viewport, not innerHeight (the Galaxy S25 gap)", () => {
    // Android Chrome: innerHeight includes the hidden address bar; the visible area doesn't.
    (window as unknown as { happyDOM: { setViewport(v: object): void } }).happyDOM.setViewport({ width: 390, height: 836 });
    vv.set({ height: 448, offsetTop: 0 });
    expect(vars()).toMatchObject({ "--ca-vv-top": "0px", "--ca-vv-height": "448px" });
  });

  it("follows panning and zoom on both axes", () => {
    vv.set({ width: 195, height: 390, offsetLeft: 120, offsetTop: 200, scale: 2 }, "scroll");
    expect(vars()).toEqual({ "--ca-vv-top": "200px", "--ca-vv-left": "120px", "--ca-vv-width": "195px", "--ca-vv-height": "390px" });
  });

  it("clears its placement and the scroll lock when it closes", () => {
    vv.set({ height: 340 });
    expect(document.documentElement.style.overflow).toBe("hidden");
    widget.close();
    vi.advanceTimersByTime(CLOSE_FALLBACK_MS);
    expect(dialog.open).toBe(false);
    expect(dialog.classList.contains("fitted")).toBe(false);
    expect(Object.values(vars()).every((value) => value === "")).toBe(true);
    expect(document.documentElement.style.overflow).toBe("");
  });
});
