// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWidgetHandler } from "../src/widget/handler.js";
import type { WidgetConfig } from "../src/widget/types.js";
import { AssistantWidget } from "../widget/ui.js";

const config: WidgetConfig = await (
  await createWidgetHandler().fetch(new Request("https://api.test/api/widget?client=upland"))
).json();

/** A visual viewport we can move, like a phone's when the keyboard opens. */
class FakeViewport extends EventTarget {
  height = 780;
  offsetTop = 0;
  scale = 1;
  set(changes: Partial<Pick<FakeViewport, "height" | "offsetTop" | "scale">>) {
    Object.assign(this, changes);
    this.dispatchEvent(new Event("resize"));
  }
}

/** The box fixed elements are placed in. happy-dom doesn't lay out, so the probe reports this. */
const FIXED_BOX = { top: 0, bottom: 780, left: 0, right: 0, width: 0, height: 780, x: 0, y: 0 };

let vv: FakeViewport;
let host: HTMLDivElement;
let widget: AssistantWidget;
let dialog: HTMLDialogElement;
const original = Object.getOwnPropertyDescriptor(window, "visualViewport");

beforeEach(() => {
  (window as unknown as { happyDOM: { setViewport(v: object): void } }).happyDOM.setViewport({ width: 390, height: 780 });
  vv = new FakeViewport();
  Object.defineProperty(window, "visualViewport", { value: vv, configurable: true });
  const rect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("probe") ? ({ ...FIXED_BOX, toJSON: () => FIXED_BOX } as DOMRect) : rect.call(this);
  });
  host = document.createElement("div");
  document.body.append(host);
  widget = new AssistantWidget(config, "https://api.test", host);
  dialog = host.shadowRoot!.querySelector("dialog")!;
  widget.open();
});

afterEach(() => {
  vi.restoreAllMocks();
  host.remove();
  if (original) Object.defineProperty(window, "visualViewport", original);
  else delete (window as { visualViewport?: unknown }).visualViewport;
});

describe("the phone sheet and what covers the screen", () => {
  it("sits at the bottom when nothing covers it", () => {
    expect(dialog.classList.contains("sheet")).toBe(true);
    expect(dialog.classList.contains("keyboard")).toBe(false);
  });

  it("fills exactly the visible area, pinned by its top, while a keyboard is up", () => {
    vv.set({ height: 339.5, offsetTop: 20.5 });
    expect(dialog.classList.contains("keyboard")).toBe(true);
    expect(dialog.style.getPropertyValue("--ca-vv-top")).toBe("20.5px");
    expect(dialog.style.getPropertyValue("--ca-vv-height")).toBe("339.5px");
  });

  it("moves for a strip as small as a shortcut bar", () => {
    vv.set({ height: 730 });
    expect(dialog.classList.contains("keyboard")).toBe(true);
  });

  it("stays fitted to the visible area when the page is zoomed", () => {
    vv.set({ height: 340, offsetTop: 20 });
    vv.set({ height: 170, offsetTop: 100, scale: 2 });
    expect(dialog.classList.contains("keyboard")).toBe(true);
    expect(dialog.style.getPropertyValue("--ca-vv-top")).toBe("100px");
    expect(dialog.style.getPropertyValue("--ca-vv-height")).toBe("170px");
  });

  it("goes back to the bottom when the keyboard closes, and clears everything on close", async () => {
    vv.set({ height: 340 });
    vv.set({ height: 780 });
    expect(dialog.classList.contains("keyboard")).toBe(false);
    vv.set({ height: 340 });
    widget.close();
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(dialog.classList.contains("keyboard")).toBe(false);
    expect(dialog.style.getPropertyValue("--ca-vv-top")).toBe("");
    expect(dialog.style.getPropertyValue("--ca-vv-height")).toBe("");
  });
});
