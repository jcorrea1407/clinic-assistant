import type { WidgetConfig } from "../src/widget/types.js";

// The widget's stylesheet, inside its shadow root, so the site's CSS and the
// widget's never meet. Sizes and type come from Upland's Figma file, page
// "Widget · states" (component "Widget sheet"); colours and fonts come from
// the client's theme.
//
// Motion: transform and opacity only, and every animation has a reduced-motion
// version (portfolio CLAUDE.md). Curves and durations follow Emil Kowalski's
// animation guidance (the `animate` skill).

/** Panel above this width; bottom sheet below it. */
export const DESKTOP_QUERY = "(min-width: 768px)";
/**
 * Exactly the widths DESKTOP_QUERY doesn't match. Written `not all and (…)`, not
 * `not (…)`: Safari before 16.4 drops the shorter Level 4 form, so the rule never applies.
 */
const PHONE_QUERY = `not all and ${DESKTOP_QUERY}`;

function rgba(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/**
 * The scrim behind the phone sheet, with literal values: browsers before the
 * 2023 spec change (Safari up to 17.3) don't let ::backdrop inherit custom properties.
 */
export function backdropStyles(theme: WidgetConfig["theme"]): string {
  return `
dialog.sheet::backdrop {
  background: ${rgba(theme.colours.ink, 0.4)};
  opacity: 0;
  transition: opacity 500ms cubic-bezier(0.32, 0.72, 0, 1);
}
dialog.sheet.shown::backdrop { opacity: 1; }
@media (prefers-reduced-motion: reduce) {
  dialog.sheet::backdrop { transition: opacity 200ms ease; }
}
`;
}

/** Theme values as custom properties on the host. Config validation keeps them to hex colours and plain font lists. */
export function themeVariables(theme: WidgetConfig["theme"]): Record<string, string> {
  const c = theme.colours;
  return {
    "--ca-ground": c.ground,
    "--ca-panel": c.panel,
    "--ca-field": c.field,
    "--ca-on-field": c.onField,
    "--ca-ink": c.ink,
    "--ca-meta": c.meta,
    "--ca-hairline": c.hairline,
    "--ca-hairline-on-field": rgba(c.onField, 0.25),
    "--ca-accent": c.accent,
    "--ca-on-accent": c.onAccent,
    "--ca-font-display": theme.fonts.display,
    "--ca-font-body": theme.fonts.body,
    "--ca-display-weight": String(theme.displayWeight),
    "--ca-radius": `${theme.radius}px`,
  };
}

export const styles = /* css */ `
:host {
  all: initial;
  --ca-ease-out: cubic-bezier(0.23, 1, 0.32, 1);
  --ca-ease-drawer: cubic-bezier(0.32, 0.72, 0, 1);
  --ca-z: 2147483000;
  --ca-focus-ring: 0 0 0 2px var(--ca-ground), 0 0 0 4px var(--ca-ink);
}

*, *::before, *::after { box-sizing: border-box; }

button, input, textarea { font: inherit; color: inherit; }
button { background: none; border: 0; padding: 0; margin: 0; cursor: pointer; text-align: inherit; }
p, ul, h2 { margin: 0; }
[hidden] { display: none !important; }

.sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
}

/* Keyboard focus: a 2px ground ring inside a 2px ink ring (Button spec in Figma).
   The transparent outline is invisible, except in forced colours (Windows High
   Contrast), which drops box-shadows and paints outlines in a system colour. */
:focus { outline: none; }
:focus-visible { box-shadow: var(--ca-focus-ring); outline: 2px solid transparent; outline-offset: 2px; }
.red-flag :focus-visible { box-shadow: 0 0 0 2px var(--ca-field), 0 0 0 4px var(--ca-on-field); }

/* ---------- Launcher ---------- */

.launcher {
  position: fixed;
  right: max(16px, env(safe-area-inset-right));
  bottom: max(16px, env(safe-area-inset-bottom));
  z-index: var(--ca-z);
  display: inline-flex;
  align-items: center;
  padding: 14px 24px;
  border-radius: var(--ca-radius);
  background: var(--ca-field);
  color: var(--ca-on-field);
  font-family: var(--ca-font-body);
  font-weight: 500;
  font-size: 16px;
  line-height: 20px;
  -webkit-font-smoothing: antialiased;
  transition: transform 160ms var(--ca-ease-out), opacity 200ms var(--ca-ease-out);
}
/* A faint ring in the label colour, so the launcher still reads as a button
   over a band of the site in its own colour (Upland's charcoal). On a page of
   the other tone it nearly disappears. Inset, so the size doesn't change. */
.launcher { box-shadow: inset 0 0 0 1px var(--ca-hairline-on-field); }
.launcher:focus-visible { box-shadow: inset 0 0 0 1px var(--ca-hairline-on-field), var(--ca-focus-ring); }
/* Forced colours drop box-shadows: give the launcher a real edge there. */
@media (forced-colors: active) {
  .launcher { border: 1px solid ButtonText; }
}
.launcher:active { transform: scale(0.97); }
@media ${DESKTOP_QUERY} {
  .launcher { right: 25px; bottom: 30px; }
}
@media ${PHONE_QUERY} {
  /* launcher: "desktop": the site has its own Ask button on phones. */
  .launcher.desktop-only { display: none; }
  /* On a phone the sheet covers the launcher anyway; hiding it keeps it out of the way of the scrim. */
  .launcher[aria-expanded="true"] { opacity: 0; pointer-events: none; }
}

/* Hover: a 1px line in the label colour draws in under the label. Mouse only. */
.underline { position: relative; }
.underline::after {
  content: "";
  position: absolute;
  left: 0; right: 0; bottom: -2px;
  height: 1px;
  background: currentColor;
  transform: scaleX(0);
  transform-origin: left;
  transition: transform 200ms var(--ca-ease-out);
}
@media (hover: hover) and (pointer: fine) {
  .launcher:hover .underline::after,
  .book:hover .underline::after { transform: scaleX(1); }
}
/* Reduced motion: the line fades in instead of drawing across. */
@media (prefers-reduced-motion: reduce) {
  .underline::after { transform: scaleX(1); opacity: 0; transition: opacity 200ms ease; }
}
@media (prefers-reduced-motion: reduce) and (hover: hover) and (pointer: fine) {
  .launcher:hover .underline::after,
  .book:hover .underline::after { opacity: 1; }
}

/* ---------- Panel / sheet ---------- */

dialog {
  position: fixed;
  margin: 0;
  padding: 0;
  border: 1px solid var(--ca-hairline);
  background: var(--ca-ground);
  color: var(--ca-ink);
  font-family: var(--ca-font-body);
  font-size: 16px;
  line-height: 24px;
  -webkit-font-smoothing: antialiased;
  max-width: none;
  max-height: none;
  overflow: hidden;
  flex-direction: column;
  z-index: var(--ca-z);
}
dialog[open] { display: flex; }

/* Phone: a bottom sheet over a scrim, up to 85% of the screen. */
dialog.sheet {
  --ca-sheet-height: min(720px, 85dvh);
  inset: auto 0 0 0;
  width: 100%;
  height: var(--ca-sheet-height);
  border-width: 1px 0 0;
  border-radius: var(--ca-radius) var(--ca-radius) 0 0;
  transform: translateY(100%);
  transition: transform 500ms var(--ca-ease-drawer);
}
dialog.sheet.shown { transform: translateY(0); }
/*
 * Placed from the visible area (onViewport in ui.ts): the bottom edge on the
 * visible bottom, or on the keyboard's top edge from the VirtualKeyboard API,
 * so a keyboard never covers it, and the height capped by what's visible.
 * Without visualViewport the plain rule above applies.
 */
dialog.sheet.fitted {
  --ca-sheet-height: min(720px, 85dvh, var(--ca-vv-height));
  inset: calc(var(--ca-vv-top) + var(--ca-vv-height) - var(--ca-sheet-height)) 0 auto 0;
}
dialog.sheet.covered footer { padding-bottom: 16px; }
/* The scrim (::backdrop) is in backdropStyles(): before 2023 it didn't inherit custom properties. */

/* Desktop: a 400 x 640 panel docked bottom-right, above the launcher. */
dialog.panel {
  inset: auto 24px 90px auto;
  width: 400px;
  height: min(640px, calc(100dvh - 114px));
  border-radius: var(--ca-radius);
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.12), 0 2px 8px rgba(0, 0, 0, 0.06);
  opacity: 0;
  transform: translateY(8px) scale(0.98);
  transform-origin: bottom right;
  transition: opacity 200ms var(--ca-ease-out), transform 200ms var(--ca-ease-out);
}
dialog.panel.no-launcher { bottom: 24px; height: min(640px, calc(100dvh - 48px)); }
dialog.panel.shown { opacity: 1; transform: none; }

@media (prefers-reduced-motion: reduce) {
  dialog.sheet, dialog.panel { transform: none; opacity: 0; transition: opacity 200ms ease; }
  dialog.sheet.shown, dialog.panel.shown { opacity: 1; }
  .launcher { transition: opacity 200ms ease; }
  .launcher:active { transform: none; }
}

.grabber { display: flex; justify-content: center; padding-top: 8px; flex: none; }
.grabber span { width: 36px; height: 4px; border-radius: 2px; background: var(--ca-hairline); }
dialog.panel .grabber { display: none; }

header {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  padding: 12px 16px 14px;
  border-bottom: 1px solid var(--ca-hairline);
  flex: none;
}
dialog.panel header { padding-top: 16px; }
.titles { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.title {
  font-family: var(--ca-font-display);
  font-weight: var(--ca-display-weight);
  font-size: 23px;
  line-height: 28px;
}
/* The heading takes focus only so screen readers start there; it isn't a control. */
.title:focus-visible { box-shadow: none; }
.micro { font-size: 11px; line-height: 14px; color: var(--ca-meta); }
.close { font-weight: 500; font-size: 16px; line-height: 20px; padding: 4px 0 4px 8px; flex: none; }

/* ---------- Conversation ---------- */

.body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 20px 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.body-inner { display: flex; flex-direction: column; gap: 16px; }

.assistant { display: flex; flex-direction: column; gap: 8px; }
/* Under a fact answer: "From Upland's facts · Billing". Set in capitals here, so screen readers read words, not letters. */
.source { font-size: 11px; line-height: 14px; color: var(--ca-meta); text-transform: uppercase; }
.assistant ul { padding-left: 20px; display: flex; flex-direction: column; gap: 4px; }
.visitor { align-self: flex-end; max-width: 80%; background: var(--ca-panel); padding: 10px 14px; border-radius: var(--ca-radius); white-space: pre-wrap; overflow-wrap: anywhere; }

/* Messages fade in and rise 8px. */
.enter { animation: ca-rise 240ms var(--ca-ease-out) both; }
@keyframes ca-rise { from { opacity: 0; transform: translateY(8px); } }
@media (prefers-reduced-motion: reduce) {
  .enter { animation: ca-fade 200ms ease both; }
}
@keyframes ca-fade { from { opacity: 0; } }

/* Waiting for the reply: a soft pulsing dot. */
.thinking { display: flex; align-items: center; gap: 8px; color: var(--ca-meta); font-size: 14px; line-height: 19px; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ca-meta); animation: ca-pulse 1200ms ease-in-out infinite; }
@keyframes ca-pulse { 50% { opacity: 0.3; } }
@media (prefers-reduced-motion: reduce) { .dot { animation: none; } }

.caps {
  font-weight: 600;
  font-size: 13px;
  line-height: 16px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--ca-meta);
}

.row {
  display: flex;
  gap: 12px;
  align-items: center;
  width: 100%;
  color: inherit;
  text-decoration: none;
}
.row .text { flex: 1; min-width: 0; }
.arrow { font-weight: 500; font-size: 17px; line-height: 22px; flex: none; }

.suggestions { display: flex; flex-direction: column; }
.suggestion { padding: 14px 0; border-bottom: 1px solid var(--ca-hairline); }

/* Routing: one row per practitioner, each with a Book button. */
.practitioners { display: flex; flex-direction: column; }
.practitioner { padding: 12px 0; border-top: 1px solid var(--ca-hairline); }
.practitioner .name { font-weight: 500; font-size: 15px; line-height: 22px; }
.practitioner .role { font-size: 14px; line-height: 19px; color: var(--ca-meta); }
.stagger { animation: ca-rise 240ms var(--ca-ease-out) both; animation-delay: calc(var(--i, 0) * 60ms); }
@media (prefers-reduced-motion: reduce) { .stagger { animation: ca-fade 200ms ease both; } }

.book {
  flex: none;
  display: inline-flex;
  padding: 10px 18px;
  border-radius: var(--ca-radius);
  background: var(--ca-accent);
  color: var(--ca-on-accent);
  font-weight: 600;
  font-size: 16px;
  line-height: 20px;
  text-decoration: none;
  transition: transform 160ms var(--ca-ease-out);
}
.book:active { transform: scale(0.97); }
@media (prefers-reduced-motion: reduce) { .book:active { transform: none; } }

.link { font-weight: 500; font-size: 15px; line-height: 22px; text-align: left; }
.link-body { font-size: 16px; line-height: 24px; text-align: left; }
[data-ended] .assistant .link-body { display: none; }

/* Red flag: fixed text on charcoal, never animated in. */
.red-flag {
  background: var(--ca-field);
  color: var(--ca-on-field);
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  border-radius: var(--ca-radius);
}
.red-flag .caps { color: inherit; }
.call { padding: 12px 0; border-top: 1px solid var(--ca-hairline-on-field); }
.call .label { font-family: var(--ca-font-display); font-weight: var(--ca-display-weight); font-size: 23px; line-height: 28px; }
.call .detail { font-size: 14px; line-height: 19px; }

/* ---------- Footer: the message box ---------- */

footer {
  flex: none;
  border-top: 1px solid var(--ca-hairline);
  padding: 12px 16px max(16px, env(safe-area-inset-bottom));
  display: flex;
  flex-direction: column;
  gap: 10px;
}
form.composer { display: flex; gap: 8px; align-items: stretch; }
.composer[data-ended] .field, .composer[data-ended] .send { opacity: 0.45; }
.field {
  flex: 1;
  min-width: 0;
  border: 1px solid var(--ca-hairline);
  border-radius: var(--ca-radius);
  background: transparent;
  padding: 11px 14px;
  font-size: 16px;
  line-height: 24px;
  resize: none;
}
textarea.field { field-sizing: content; min-height: 48px; max-height: 120px; }
.field::placeholder { color: var(--ca-meta); opacity: 1; }
/* A text field shows focus whenever it has it, so a quieter mark than the double ring: a 2px ink border. */
.field:focus-visible { border-color: var(--ca-ink); box-shadow: inset 0 0 0 1px var(--ca-ink); }
.send {
  flex: none;
  width: 48px;
  height: 48px;
  align-self: flex-end;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--ca-field);
  color: var(--ca-on-field);
  border-radius: var(--ca-radius);
  font-weight: 600;
  transition: transform 160ms var(--ca-ease-out);
}
.send:active { transform: scale(0.97); }
.send:disabled { cursor: default; }
@media (prefers-reduced-motion: reduce) { .send:active { transform: none; } }
.links { display: flex; justify-content: space-between; align-items: center; gap: 12px; }

/* ---------- Handoff form and Sent ---------- */

.form { display: flex; flex-direction: column; gap: 14px; }
.form label.name { display: block; font-weight: 500; font-size: 15px; line-height: 22px; margin-bottom: 6px; }
.form .field { width: 100%; }
.form textarea.field { min-height: 72px; }
.error { color: var(--ca-ink); font-size: 14px; line-height: 19px; margin-top: 6px; }
.error::before { content: "⚠ "; }
.chip { align-self: flex-start; background: var(--ca-panel); padding: 6px 10px; font-size: 14px; line-height: 19px; border-radius: var(--ca-radius); }
.consent { display: flex; gap: 12px; align-items: flex-start; font-size: 14px; line-height: 19px; cursor: pointer; }
.consent input {
  appearance: none;
  flex: none;
  width: 22px;
  height: 22px;
  margin: 0;
  border: 1.5px solid var(--ca-ink);
  border-radius: 3px;
  display: grid;
  place-content: center;
  cursor: pointer;
}
.consent input::before {
  content: "";
  width: 12px;
  height: 12px;
  background: var(--ca-ink);
  clip-path: polygon(14% 44%, 0 65%, 50% 100%, 100% 16%, 80% 0%, 43% 62%);
  transform: scale(0);
  transition: transform 120ms var(--ca-ease-out);
}
.consent input:checked::before { transform: scale(1); }
@media (prefers-reduced-motion: reduce) { .consent input::before { transition: none; } }
.submit {
  width: 100%;
  padding: 14px 24px;
  background: var(--ca-field);
  color: var(--ca-on-field);
  border-radius: var(--ca-radius);
  font-weight: 600;
  font-size: 16px;
  line-height: 20px;
  text-align: center;
  transition: transform 160ms var(--ca-ease-out), opacity 200ms ease;
}
.submit:disabled { opacity: 0.4; cursor: default; }
.submit:not(:disabled):active { transform: scale(0.97); }
@media (prefers-reduced-motion: reduce) { .submit:not(:disabled):active { transform: none; } }

.sent-title {
  font-family: var(--ca-font-display);
  font-weight: var(--ca-display-weight);
  font-size: 38px;
  line-height: 41px;
  letter-spacing: -0.02em;
}
.lead { font-size: 17px; line-height: 26px; }
.note { background: var(--ca-panel); padding: 12px 14px; display: flex; flex-direction: column; gap: 4px; border-radius: var(--ca-radius); }
.note p:last-child { font-size: 14px; line-height: 19px; }
`;
