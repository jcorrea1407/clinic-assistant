// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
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

describe("the phone sheet and the on-screen keyboard", () => {
  it("fills the visible area, pinned by its top, while the keyboard is up", () => {
    (window as unknown as { happyDOM: { setViewport(v: object): void } }).happyDOM.setViewport({ width: 390, height: 780 });
    const vv = new FakeViewport();
    Object.defineProperty(window, "visualViewport", { value: vv, configurable: true });

    const host = document.createElement("div");
    document.body.append(host);
    const widget = new AssistantWidget(config, "https://api.test", host);
    const dialog = host.shadowRoot!.querySelector("dialog")!;
    widget.open();
    expect(dialog.classList.contains("sheet")).toBe(true);
    expect(dialog.classList.contains("keyboard")).toBe(false);

    // Keyboard opens: 340px left visible, scrolled 20px down.
    vv.set({ height: 340, offsetTop: 20 });
    expect(dialog.classList.contains("keyboard")).toBe(true);
    expect(dialog.style.getPropertyValue("--ca-vv-top")).toBe("20px");
    expect(dialog.style.getPropertyValue("--ca-vv-height")).toBe("340px");

    // The address bar alone, or a pinch-zoom, isn't a keyboard.
    vv.set({ height: 724, offsetTop: 0 });
    expect(dialog.classList.contains("keyboard")).toBe(false);
    vv.set({ height: 390, scale: 2 });
    expect(dialog.classList.contains("keyboard")).toBe(false);
  });
});
