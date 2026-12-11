// A tiny element builder. Text is always set as text, never parsed as HTML,
// so nothing the model or the visitor writes can become markup.

type Attrs = Record<string, string | number | boolean | undefined | null>;
type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    el.setAttribute(name, value === true ? "" : String(value));
  }
  append(el, children);
  return el;
}

function append(el: HTMLElement, children: (Child | Child[])[]): void {
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
}

/** The element that really has focus, looking inside shadow roots. */
export function deepActiveElement(): Element | null {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

/**
 * A trigger inside a site's modal dialog (a full-screen menu, say) would open
 * the panel underneath it, because a modal sits in the top layer. So close that
 * dialog first, and return where focus should go when the widget closes.
 *
 * All of it happens inside the click: on iOS only a focus() within the tap
 * raises the keyboard. close() gives focus back synchronously; the dialog's
 * `close` event, and any site listener on it, runs a task later.
 */
export function leaveModal(trigger: Element): Element | null {
  const modals = openModalsAround(trigger);
  if (modals.length) {
    // Innermost first, so each close gives focus back to the one around it.
    for (const modal of modals) modal.close();
    return returnPoint(modals[modals.length - 1]!);
  }
  const dialog = trigger.closest("dialog");
  // The site closed its dialog on the click already: the trigger is hidden now.
  if (dialog && !dialog.open) return returnPoint(dialog);
  return trigger;
}

/** Every open modal dialog around `el`, innermost first, looking past non-modal ones. */
function openModalsAround(el: Element): HTMLDialogElement[] {
  const modals: HTMLDialogElement[] = [];
  for (let dialog = el.closest("dialog"); dialog; dialog = dialog.parentElement?.closest("dialog") ?? null) {
    if (dialog.open && isModal(dialog)) modals.push(dialog);
  }
  return modals;
}

function isModal(dialog: HTMLDialogElement): boolean {
  try {
    return dialog.matches(":modal");
  } catch {
    return true; // `:modal` needs Safari 15.6. Before that, treat any open dialog as one.
  }
}

/**
 * Where focus goes once `dialog` has closed: where the browser put it (usually
 * the control that opened the dialog), else a visible button outside the
 * dialog that opens it, else nowhere in particular.
 */
function returnPoint(dialog: HTMLDialogElement): Element | null {
  const active = deepActiveElement();
  if (active && active !== document.body && !dialog.contains(active)) return active;
  if (!dialog.id) return null;
  const invokers = document.querySelectorAll(`[commandfor="${CSS.escape(dialog.id)}"]`);
  return (
    [...invokers].find(
      (el) =>
        !dialog.contains(el) &&
        el.getAttribute("command")?.toLowerCase() === "show-modal" &&
        el.getClientRects().length > 0,
    ) ?? null
  );
}
