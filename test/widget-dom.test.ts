// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { leaveModal } from "../widget/dom.js";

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
// happy-dom lays nothing out, so getClientRects() is always empty. Treat `hidden` as not rendered.
Element.prototype.getClientRects = function (this: Element) {
  return (this.hasAttribute("hidden") ? [] : [new DOMRect(0, 0, 1, 1)]) as unknown as DOMRectList;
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
    <button commandfor="menu-dialog" command="close">Close too</button>
    <button id="menu" commandfor="menu-dialog" command="Show-Modal">Menu</button>
    <a href="#" id="outside">Ask us</a>`;
});

const dialog = () => $<HTMLDialogElement>("dialog");

describe("leaveModal", () => {
  it("leaves a trigger outside any dialog alone and returns it", () => {
    expect(leaveModal($("#outside"))).toBe($("#outside"));
  });

  it("closes the modal within the call and returns where focus went back to", () => {
    document.body.insertAdjacentHTML("beforeend", '<button id="elsewhere">Elsewhere</button>');
    // Browsers give focus back as part of close(); happy-dom doesn't, so do it here.
    dialog().addEventListener("close", () => $("#elsewhere").focus());
    dialog().showModal();
    $("#inside").focus();
    expect(leaveModal($("#inside"))).toBe($("#elsewhere"));
    expect(dialog().open).toBe(false);
  });

  it("falls back to the visible button outside the dialog that opens it, never a close button", () => {
    dialog().showModal();
    $("#inside").focus();
    expect(leaveModal($("#inside"))).toBe($("#menu"));
  });

  it("returns null when focus wasn't given back and no visible button opens the dialog", () => {
    $("#menu").setAttribute("hidden", "");
    dialog().showModal();
    $("#inside").focus();
    expect(leaveModal($("#inside"))).toBeNull();
  });

  it("doesn't return focus to a trigger the site already hid by closing its dialog", () => {
    expect(leaveModal($("#inside"))).toBe($("#menu"));
  });

  it("closes a modal around a non-modal dialog the trigger sits in", () => {
    document.body.innerHTML = `
      <dialog id="outer"><dialog open id="inner"><a href="#" id="nested">Ask us</a></dialog></dialog>`;
    $<HTMLDialogElement>("#outer").showModal();
    leaveModal($("#nested"));
    expect($<HTMLDialogElement>("#outer").open).toBe(false);
  });

  it("closes every modal around the trigger, not just the innermost", () => {
    document.body.innerHTML = `
      <dialog id="outer"><dialog id="inner"><a href="#" id="nested">Ask us</a></dialog></dialog>`;
    $<HTMLDialogElement>("#outer").showModal();
    $<HTMLDialogElement>("#inner").showModal();
    leaveModal($("#nested"));
    expect($<HTMLDialogElement>("#inner").open).toBe(false);
    expect($<HTMLDialogElement>("#outer").open).toBe(false);
  });

  it("leaves a non-modal open dialog open", () => {
    dialog().show();
    expect(leaveModal($("#inside"))).toBe($("#inside"));
    expect(dialog().open).toBe(true);
  });
});
