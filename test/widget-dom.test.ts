// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { leaveModalThen } from "../widget/dom.js";

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector(selector) as T;

// happy-dom doesn't know `:modal` (it never matches), so track showModal() here.
const modals = new WeakSet<Element>();
const { showModal, close } = HTMLDialogElement.prototype;
const { matches } = Element.prototype;
HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
  showModal.call(this);
  modals.add(this);
};
HTMLDialogElement.prototype.close = function (this: HTMLDialogElement, ...args: [string?]) {
  modals.delete(this);
  close.apply(this, args);
};
Element.prototype.matches = function (this: Element, selector: string) {
  return selector === ":modal" ? modals.has(this) : matches.call(this, selector);
} as typeof matches;

beforeEach(() => {
  document.body.innerHTML = `
    <dialog id="menu-dialog">
      <button commandfor="menu-dialog" command="close">Close</button>
      <a href="#" id="inside">Ask us</a>
    </dialog>
    <button id="menu" commandfor="menu-dialog" command="show-modal">Menu</button>
    <a href="#" id="outside">Ask us</a>`;
});

/** Runs leaveModalThen and resolves with the opener it hands to `open`. */
const openerFor = (trigger: Element) =>
  new Promise<Element | null>((resolve) => leaveModalThen(trigger, resolve));
const dialog = () => $<HTMLDialogElement>("dialog");

describe("leaveModalThen", () => {
  it("opens at once from a trigger outside any dialog, returning focus to it", () => {
    let opener: Element | null | undefined;
    leaveModalThen($("#outside"), (el) => (opener = el));
    expect(opener).toBe($("#outside"));
  });

  it("closes the modal first and opens only after the site's close listeners ran", async () => {
    document.body.insertAdjacentHTML("beforeend", '<button id="elsewhere">Elsewhere</button>');
    const order: string[] = [];
    // Browsers give focus back on close; happy-dom doesn't, so the site's listener does it here.
    dialog().addEventListener("close", () => {
      order.push("site");
      $("#elsewhere").focus();
    });
    dialog().showModal();
    $("#inside").focus();
    const opened = new Promise<Element | null>((resolve) =>
      leaveModalThen($("#inside"), (el) => {
        order.push("widget");
        resolve(el);
      }),
    );
    expect(dialog().open).toBe(false);
    expect(await opened).toBe($("#elsewhere"));
    expect(order).toEqual(["site", "widget"]);
  });

  it("falls back to the opening button outside the dialog, never its close button", async () => {
    dialog().showModal();
    $("#inside").focus();
    expect(await openerFor($("#inside"))).toBe($("#menu"));
  });

  it("hands over null when focus wasn't given back and nothing outside opens the dialog", async () => {
    $("#menu").remove();
    dialog().showModal();
    $("#inside").focus();
    expect(await openerFor($("#inside"))).toBeNull();
  });

  it("doesn't return focus to a trigger the site already hid by closing its dialog", async () => {
    expect(await openerFor($("#inside"))).toBe($("#menu"));
  });

  it("closes a modal around a non-modal dialog the trigger sits in", async () => {
    document.body.innerHTML = `
      <dialog id="outer"><dialog open id="inner"><a href="#" id="nested">Ask us</a></dialog></dialog>`;
    $<HTMLDialogElement>("#outer").showModal();
    await openerFor($("#nested"));
    expect($<HTMLDialogElement>("#outer").open).toBe(false);
  });

  it("leaves a non-modal open dialog open", () => {
    let opener: Element | null | undefined;
    dialog().show();
    leaveModalThen($("#inside"), (el) => (opener = el));
    expect(opener).toBe($("#inside"));
    expect(dialog().open).toBe(true);
  });
});
