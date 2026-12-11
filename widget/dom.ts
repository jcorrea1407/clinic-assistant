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
 * Calls `open` with where focus should go when the widget closes, after
 * leaving any modal dialog the trigger sits in. A trigger inside a site's modal
 * (a full-screen menu, say) would otherwise open the panel underneath it,
 * because a modal sits in the top layer.
 *
 * The site's own `close` listeners (a scroll unlock, a focus return) run when
 * the dialog's `close` event fires, a task after close(). Opening from that
 * event, after them, means they can't undo the widget's scroll lock or pull
 * focus out of it.
 */
export function leaveModalThen(trigger: Element, open: (opener: Element | null) => void): void {
  const modal = openModalAround(trigger);
  if (modal) {
    modal.addEventListener("close", () => open(returnPoint(modal)), { once: true });
    modal.close();
    return;
  }
  const dialog = trigger.closest("dialog");
  // The site closed its dialog on the click already: the trigger is hidden now.
  if (dialog && !dialog.open) return open(returnPoint(dialog));
  open(trigger);
}

/** The nearest open modal dialog around `el`, looking past non-modal ones. */
function openModalAround(el: Element): HTMLDialogElement | null {
  for (let dialog = el.closest("dialog"); dialog; dialog = dialog.parentElement?.closest("dialog") ?? null) {
    if (dialog.open && isModal(dialog)) return dialog;
  }
  return null;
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
 * the control that opened the dialog), else a button outside the dialog that
 * opens it, else nowhere in particular.
 */
function returnPoint(dialog: HTMLDialogElement): Element | null {
  const active = deepActiveElement();
  if (active && active !== document.body && !dialog.contains(active)) return active;
  if (!dialog.id) return null;
  const invokers = [...document.querySelectorAll(`[commandfor="${CSS.escape(dialog.id)}"]`)].filter(
    (el) => !dialog.contains(el),
  );
  return invokers.find((el) => el.getAttribute("command") === "show-modal") ?? invokers[0] ?? null;
}
