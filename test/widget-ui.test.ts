// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createWidgetHandler } from "../src/widget/handler.js";
import type { WidgetConfig } from "../src/widget/types.js";
import { AssistantWidget, roleLine } from "../widget/ui.js";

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
    const priya = { slug: "priya-nair", label: "Dr. Priya Nair, chiropractor", name: "Dr. Priya Nair", title: "Chiropractor", bookingUrl: "/book?with=priya-nair", firstVisit: { price: "$130", minutes: 45 } };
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
    expect($(".practitioner .role").textContent).toBe("Chiropractor · first visit $130 · 45 min");
    expect($("[role=status]").textContent).toBe(
      "Dr. Priya Nair treats jaw pain. Booking options: Dr. Priya Nair, chiropractor.",
    );
    vi.restoreAllMocks();
  });

  it("labels a fact answer with its source once the reply is done", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      sse([
        { type: "tier", tier: "question", practitioners: [] },
        { type: "text", text: "Yes, we bill Alberta Blue Cross directly." },
        { type: "done", ended: false, topic: "billing" },
      ]),
    );
    widget.open();
    root.querySelectorAll<HTMLButtonElement>(".suggestion")[0]!.click();
    await vi.waitFor(() => expect(root.querySelector(".source")).not.toBeNull());
    expect($(".source").textContent).toBe("From Upland's facts · Billing");
    vi.restoreAllMocks();
  });

  it("puts Ask the front desk under a handed-off reply, and opens the form with the question", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      sse([
        { type: "tier", tier: "question", practitioners: [], handoff: true },
        { type: "text", text: "I don't know that. Use Ask the front desk below and they'll reply." },
        { type: "done", ended: false },
      ]),
    );
    widget.open();
    $<HTMLTextAreaElement>("textarea").value = "Can I bring my dog?";
    $<HTMLFormElement>("form.composer").requestSubmit();
    await vi.waitFor(() => expect(root.querySelector(".assistant button.link-body")).not.toBeNull());
    const ask = $<HTMLButtonElement>(".assistant button.link-body");
    expect(ask.textContent).toBe("Ask the front desk →");
    ask.click();
    expect($<HTMLTextAreaElement>("form.form textarea").value).toBe("Can I bring my dog?");
    vi.restoreAllMocks();
  });

  it("prefills the question that reply answered, not the latest one, and announces the button", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        sse([
          { type: "tier", tier: "question", practitioners: [], handoff: true },
          { type: "text", text: "I don't know that." },
          { type: "done", ended: false },
        ]),
      )
      .mockResolvedValueOnce(
        sse([
          { type: "tier", tier: "question", practitioners: [], handoff: false },
          { type: "text", text: "We're open 7 to 8." },
          { type: "done", ended: false, topic: "hours" },
        ]),
      );
    widget.open();
    $<HTMLTextAreaElement>("textarea").value = "Can I bring my dog?";
    $<HTMLFormElement>("form.composer").requestSubmit();
    await vi.waitFor(() => expect(root.querySelector(".assistant button.link-body")).not.toBeNull());
    expect($("[role=status]").textContent).toContain("Ask the front desk button below.");
    $<HTMLTextAreaElement>("textarea").value = "What are your hours?";
    $<HTMLFormElement>("form.composer").requestSubmit();
    await vi.waitFor(() => expect(root.querySelector(".source")).not.toBeNull());
    $<HTMLButtonElement>(".assistant button.link-body").click();
    expect($<HTMLTextAreaElement>("form.form textarea").value).toBe("Can I bring my dog?");
    vi.restoreAllMocks();
  });

  it("shows no button in the reply without the handoff flag (an older server)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      sse([
        { type: "tier", tier: "question", practitioners: [] },
        { type: "text", text: "We're open 7 to 8." },
        { type: "done", ended: false, topic: "hours" },
      ]),
    );
    widget.open();
    root.querySelectorAll<HTMLButtonElement>(".suggestion")[0]!.click();
    await vi.waitFor(() => expect(root.querySelector(".source")).not.toBeNull());
    expect(root.querySelector(".assistant button.link-body")).toBeNull();
    vi.restoreAllMocks();
  });

  it("shows no source label when the reply has no topic", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      sse([
        { type: "tier", tier: "question", practitioners: [] },
        { type: "text", text: "I don't know that. I can pass it to the front desk." },
        { type: "done", ended: false },
      ]),
    );
    widget.open();
    root.querySelectorAll<HTMLButtonElement>(".suggestion")[0]!.click();
    await vi.waitFor(() => expect(widget.isOpen && !root.querySelector(".thinking")).toBe(true));
    await vi.waitFor(() => expect($("[role=status]").textContent).toContain("I don't know that"));
    expect(root.querySelector(".source")).toBeNull();
    vi.restoreAllMocks();
  });

  it("tags no practitioner from a later turn when an older reply's button opens the form", async () => {
    const priya = { slug: "priya-nair", label: "Dr. Priya Nair, chiropractor", name: "Dr. Priya Nair", title: "Chiropractor", bookingUrl: "/book?with=priya-nair", firstVisit: null };
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(sse([{ type: "tier", tier: "question", practitioners: [], handoff: true }, { type: "text", text: "I don't know." }, { type: "done", ended: false }]))
      .mockResolvedValueOnce(sse([{ type: "tier", tier: "concern", practitioners: [priya], handoff: false }, { type: "text", text: "Priya can help." }, { type: "done", ended: false }]));
    widget.open();
    $<HTMLTextAreaElement>("textarea").value = "Can I bring my dog?";
    $<HTMLFormElement>("form.composer").requestSubmit();
    await vi.waitFor(() => expect(root.querySelector(".assistant button.link-body")).not.toBeNull());
    $<HTMLTextAreaElement>("textarea").value = "Jaw pain";
    $<HTMLFormElement>("form.composer").requestSubmit();
    await vi.waitFor(() => expect(root.querySelector(".practitioner")).not.toBeNull());
    root.querySelector<HTMLButtonElement>('.assistant button[aria-label="Ask the front desk about this question"]')!.click();
    expect($<HTMLTextAreaElement>("form.form textarea").value).toBe("Can I bring my dog?");
    expect(root.querySelector(".chip")).toBeNull();
    vi.restoreAllMocks();
  });

  it("hides the buttons under earlier replies once a red flag ends the chat", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(sse([{ type: "tier", tier: "question", practitioners: [], handoff: true }, { type: "text", text: "I don't know." }, { type: "done", ended: false }]))
      .mockResolvedValueOnce(sse([{ type: "tier", tier: "red-flag", practitioners: [], handoff: false }, { type: "text", text: "Call 911." }, { type: "done", ended: true }]));
    widget.open();
    $<HTMLTextAreaElement>("textarea").value = "Can I bring my dog?";
    $<HTMLFormElement>("form.composer").requestSubmit();
    await vi.waitFor(() => expect(root.querySelector(".assistant button.link-body")).not.toBeNull());
    $<HTMLTextAreaElement>("textarea").value = "Chest pain";
    $<HTMLFormElement>("form.composer").requestSubmit();
    await vi.waitFor(() => expect($<HTMLTextAreaElement>("textarea").disabled).toBe(true));
    expect($(".body-inner").hasAttribute("data-ended")).toBe(true);
    $<HTMLButtonElement>(".assistant button.link-body").click();
    expect(root.querySelector("form.form")).toBeNull();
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

  it("keeps focus on the footer link when a reply finishes", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      sse([
        { type: "tier", tier: "question", practitioners: [] },
        { type: "text", text: "We're open 7 to 8." },
        { type: "done", ended: false },
      ]),
    );
    widget.open();
    $<HTMLTextAreaElement>("textarea").value = "Hours?";
    $<HTMLFormElement>("form.composer").requestSubmit();
    const link = $<HTMLButtonElement>(".links .link");
    link.focus();
    await vi.waitFor(() => expect($("[role=status]").textContent).toBe("We're open 7 to 8."));
    expect(root.activeElement).toBe(link);
    expect(link.isConnected).toBe(true);
    vi.restoreAllMocks();
  });

  it("brings the visitor back from the handoff form when a red flag arrives", async () => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => (finish = resolve));
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        await gate;
        for (const e of [
          { type: "tier", tier: "red-flag", practitioners: [] },
          { type: "text", text: "It may need urgent care. Call 911." },
          { type: "done", ended: true },
        ]) controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}

`));
        controller.close();
      },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(body));
    widget.open();
    $<HTMLTextAreaElement>("textarea").value = "Chest pain";
    $<HTMLFormElement>("form.composer").requestSubmit();
    await settle();
    $<HTMLButtonElement>(".links .link").click();
    expect($("#ca-title").textContent).toBe("Ask the front desk");
    finish();
    await vi.waitFor(() => expect(root.querySelector(".red-flag")).not.toBeNull());
    expect($("#ca-title").textContent).toBe("Ask Upland");
    vi.restoreAllMocks();
  });

  it("sends on Enter without requestSubmit (Safari 15)", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(sse([{ type: "done", ended: false }]));
    const form = $<HTMLFormElement>("form.composer");
    Object.defineProperty(form, "requestSubmit", { value: undefined });
    widget.open();
    const input = $<HTMLTextAreaElement>("textarea");
    input.value = "Hours?";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await settle();
    expect(fetch).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
  });

  it("keeps the visitor's draft when they tap a suggestion", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(sse([{ type: "done", ended: false }]));
    widget.open();
    $<HTMLTextAreaElement>("textarea").value = "Do you take Blue Cross for massage";
    root.querySelector<HTMLButtonElement>(".suggestion")!.click();
    await settle();
    expect($<HTMLTextAreaElement>("textarea").value).toBe("Do you take Blue Cross for massage");
    vi.restoreAllMocks();
  });

  it("names the honeypot so autofill leaves it alone", () => {
    widget.open();
    $<HTMLButtonElement>(".links .link").click();
    const trap = $<HTMLInputElement>("input[tabindex='-1']");
    expect(trap.name).not.toMatch(/website|url|homepage/i);
    expect(trap.hasAttribute("data-1p-ignore")).toBe(true);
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

describe("the launcher setting", () => {
  const mount = (launcher: WidgetConfig["launcher"]) => {
    const host = document.createElement("div");
    document.body.append(host);
    const instance = new AssistantWidget({ ...config, launcher }, "https://api.test", host);
    return { instance, shadow: host.shadowRoot! };
  };

  it('"desktop" keeps the launcher but hides it below the desktop width', () => {
    const { shadow } = mount("desktop");
    expect(shadow.querySelector(".launcher")!.classList.contains("desktop-only")).toBe(true);
    const css = shadow.querySelector("style")!.textContent!;
    // `not all and (…)`, which Safari before 16.4 parses; it drops `not (…)`.
    expect(css).toMatch(
      /@media not all and \(min-width: 768px\)\s*\{[^}]*\.launcher\.desktop-only\s*\{\s*display:\s*none;?\s*\}/,
    );
  });

  it('"desktop" docks the panel above the launcher, as true does', () => {
    for (const launcher of ["desktop", true] as const) {
      const { instance, shadow } = mount(launcher);
      instance.open();
      const dialog = shadow.querySelector("dialog")!;
      expect(dialog.classList.contains("panel")).toBe(true);
      expect(dialog.classList.contains("no-launcher")).toBe(false);
    }
  });

  it("true shows the launcher at every width", () => {
    const { shadow } = mount(true);
    expect(shadow.querySelector(".launcher")!.classList.contains("desktop-only")).toBe(false);
  });

  it("false leaves the launcher out and docks the panel lower", () => {
    const { instance, shadow } = mount(false);
    expect(shadow.querySelector(".launcher")).toBeNull();
    instance.open();
    const dialog = shadow.querySelector("dialog")!;
    expect(dialog.classList.contains("panel")).toBe(true);
    expect(dialog.classList.contains("no-launcher")).toBe(true);
  });
});

describe("roleLine", () => {
  const priya = { slug: "priya-nair", label: "Dr. Priya Nair, chiropractor", name: "Dr. Priya Nair", title: "Chiropractor", bookingUrl: "/book?with=priya-nair" };

  it("adds the first-visit price and minutes when there is one", () => {
    expect(roleLine({ ...priya, firstVisit: { price: "$130", minutes: 45 } })).toBe("Chiropractor · first visit $130 · 45 min");
  });

  it("prints only the title when there's no price", () => {
    expect(roleLine({ ...priya, firstVisit: null })).toBe("Chiropractor");
  });
});
