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
 * dialog first and return where focus should go when the widget closes: the
 * element the browser gave focus back to, usually the control that opened the
 * dialog. A trigger that isn't in an open modal is its own return point.
 */
export function leaveModal(trigger: Element): Element | null {
  const dialog = trigger.closest("dialog");
  if (!dialog?.open || !isModal(dialog)) return trigger;
  dialog.close();
  const restored = deepActiveElement();
  if (restored && restored !== document.body && !dialog.contains(restored)) return restored;
  // No focus given back (the dialog was opened from script, or the browser
  // doesn't restore it): try the button that opens the dialog.
  return dialog.id ? document.querySelector(`[commandfor="${CSS.escape(dialog.id)}"]`) : null;
}

function isModal(dialog: HTMLDialogElement): boolean {
  try {
    return dialog.matches(":modal");
  } catch {
    return true; // `:modal` needs Safari 15.6. Before that, treat any open dialog as one.
  }
}
