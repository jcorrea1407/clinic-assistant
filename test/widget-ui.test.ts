// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createWidgetHandler } from "../src/widget/handler.js";
import type { WidgetConfig } from "../src/widget/types.js";
import { AssistantWidget } from "../widget/ui.js";

const config: WidgetConfig = await (
  await createWidgetHandler().fetch(new Request("https://api.test/api/widget?client=upland"))
).json();

function sse(events: unknown[]): Response {
  return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

let widget: AssistantWidget;
let root: ShadowRoot;
const $ = <T extends Element = HTMLElement>(selector: string) => root.querySelector(selector) as T;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  document.body.innerHTML = '<a href="#" id="trigger">Ask us</a>';
  const host = document.createElement("div");
  document.body.append(host);
  widget = new AssistantWidget(config, "https://api.test", host);
  root = host.shadowRoot!;
});

describe("the widget", () => {
  it("names its dialog and wires the launcher to it", () => {
    const launcher = $(".launcher");
    expect(launcher.getAttribute("aria-controls")).toBe("ca-dialog");
    expect(launcher.getAttribute("aria-expanded")).toBe("false");
    expect($("dialog").getAttribute("aria-labelledby")).toBe("ca-title");
    expect($("#ca-title").textContent).toBe("Ask Upland");
    expect($("textarea").getAttribute("aria-label")).toBe("Your question");
    expect($(".send").getAttribute("aria-label")).toBe("Send");
  });

  it("opens with the prefill in the message box, unsent", () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    widget.open({ prefill: "I'm not sure who to see." });
    expect($<HTMLDialogElement>("dialog").open).toBe(true);
    expect($(".launcher").getAttribute("aria-expanded")).toBe("true");
    expect($<HTMLTextAreaElement>("textarea").value).toBe("I'm not sure who to see.");
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  it("closes on Esc and gives focus back to what opened it", async () => {
    const trigger = document.getElementById("trigger")!;
    widget.open({ opener: trigger });
    $("dialog").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(widget.isOpen).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect($<HTMLDialogElement>("dialog").open).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it("shows booking rows after a routing reply and announces it once", async () => {
    const priya = { slug: "priya-nair", label: "Dr. Priya Nair, chiropractor", name: "Dr. Priya Nair", title: "Chiropractor", bookingUrl: "/book?with=priya-nair" };
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      sse([
        { type: "tier", tier: "concern", practitioners: [priya] },
        { type: "text", text: "Dr. Priya Nair treats jaw pain." },
        { type: "done", ended: false },
      ]),
    );
    widget.open();
    root.querySelectorAll<HTMLButtonElement>(".suggestion")[1]!.click();
    await vi.waitFor(() => expect(root.querySelector(".book")).not.toBeNull());
    const book = $<HTMLAnchorElement>(".book");
    expect(book.getAttribute("href")).toBe("/book?with=priya-nair");
    expect(book.getAttribute("aria-label")).toBe("Book with Dr. Priya Nair");
    expect($("[role=status]").textContent).toBe(
      "Dr. Priya Nair treats jaw pain. Booking options: Dr. Priya Nair, chiropractor.",
    );
    vi.restoreAllMocks();
  });

  it("locks the message box after a red flag until a new chat starts", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      sse([
        { type: "tier", tier: "red-flag", practitioners: [] },
        { type: "text", text: "It may need urgent care. Call 911." },
        { type: "done", ended: true },
      ]),
    );
    widget.open();
    $<HTMLTextAreaElement>("textarea").value = "Chest pain";
    $<HTMLFormElement>("form.composer").requestSubmit();
    await vi.waitFor(() => expect($<HTMLTextAreaElement>("textarea").disabled).toBe(true));
    expect([...root.querySelectorAll(".call")].map((a) => a.getAttribute("href"))).toEqual(["tel:911", "tel:811"]);
    expect($("[role=alert]").textContent).toBe("It may need urgent care. Call 911.");
    $<HTMLButtonElement>(".links .link").click();
    expect($<HTMLTextAreaElement>("textarea").disabled).toBe(false);
    expect(root.querySelector(".red-flag")).toBeNull();
    vi.restoreAllMocks();
  });

  it("shows the fixed failure text when the request fails", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new TypeError("Failed to fetch"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    widget.open();
    $<HTMLTextAreaElement>("textarea").value = "Hours?";
    $<HTMLFormElement>("form.composer").requestSubmit();
    await vi.waitFor(() => expect($("[role=status]").textContent).toBe(config.errorText));
    await settle();
    vi.restoreAllMocks();
  });

  it("tidies up when the browser closes the sheet itself", async () => {
    const trigger = document.getElementById("trigger")!;
    widget.open({ opener: trigger });
    $<HTMLDialogElement>("dialog").close();
    await settle();
    expect(widget.isOpen).toBe(false);
    expect($(".launcher").getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("goes back to the chat to show a prefill that arrives on the handoff form", () => {
    widget.open();
    $<HTMLButtonElement>(".links .link").click();
    expect($("#ca-title").textContent).toBe("Ask the front desk");
    widget.open({ prefill: "Who treats jaw pain?" });
    expect($("#ca-title").textContent).toBe("Ask Upland");
    expect($<HTMLTextAreaElement>("textarea").value).toBe("Who treats jaw pain?");
  });

  it("says the form wasn't accepted, not that sending failed, on a 400", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ error: "bad" }, { status: 400 }));
    widget.open();
    $<HTMLButtonElement>(".links .link").click();
    $<HTMLTextAreaElement>("#ca-question").value = "Saturday?";
    $<HTMLInputElement>("#ca-name").value = "Sam";
    $<HTMLInputElement>("#ca-contact").value = "sam@example.com";
    $<HTMLInputElement>("#ca-consent").click();
    $<HTMLFormElement>("form.form").requestSubmit();
    await vi.waitFor(() => expect($(".form [role=alert]").hidden).toBe(false));
    expect($(".form [role=alert]").textContent).toContain("Check your email or phone number");
    vi.restoreAllMocks();
  });

  it("keeps Send disabled on the handoff form until consent is ticked", () => {
    widget.open();
    $<HTMLButtonElement>(".links .link").click();
    const submit = $<HTMLButtonElement>(".submit");
    expect(submit.disabled).toBe(true);
    $<HTMLInputElement>("#ca-consent").click();
    expect(submit.disabled).toBe(false);
    expect($("label.consent").textContent).toBe(config.handoff.consent);
  });
});
