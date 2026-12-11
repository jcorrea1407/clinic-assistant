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
Element.prototype.matches = function (this: Element, selector: string) {
  return selector === ":modal" ? modals.has(this) : matches.call(this, selector);
} as typeof matches;

beforeEach(() => {
  document.body.innerHTML = `
    <button id="menu" commandfor="menu-dialog" command="show-modal">Menu</button>
    <dialog id="menu-dialog"><a href="#" id="inside">Ask us</a></dialog>
    <a href="#" id="outside">Ask us</a>`;
});

describe("leaveModal", () => {
  it("leaves a trigger outside any dialog alone and returns it", () => {
    expect(leaveModal($("#outside"))).toBe($("#outside"));
  });

  it("closes the modal the trigger is in and returns the element focus went back to", () => {
    document.body.insertAdjacentHTML("beforeend", '<button id="elsewhere">Elsewhere</button>');
    // Browsers give focus back on close; happy-dom doesn't, so do it here.
    $("dialog").addEventListener("close", () => $("#elsewhere").focus());
    $<HTMLDialogElement>("dialog").showModal();
    $("#inside").focus();
    const opener = leaveModal($("#inside"));
    expect($<HTMLDialogElement>("dialog").open).toBe(false);
    expect(opener).toBe($("#elsewhere"));
  });

  it("falls back to the button that opens the dialog when focus wasn't given back", () => {
    $<HTMLDialogElement>("dialog").showModal();
    $("#inside").focus();
    expect(leaveModal($("#inside"))).toBe($("#menu"));
  });

  it("returns null when focus wasn't given back and nothing opens the dialog", () => {
    $("#menu").remove();
    $<HTMLDialogElement>("dialog").showModal();
    expect(leaveModal($("#inside"))).toBeNull();
  });

  it("leaves a non-modal open dialog open", () => {
    $<HTMLDialogElement>("dialog").show();
    expect(leaveModal($("#inside"))).toBe($("#inside"));
    expect($<HTMLDialogElement>("dialog").open).toBe(true);
  });
});
