import type { PublicFactSheet } from "./schema.js";
import type { FactSource } from "./source.js";

/** Where the facts in use came from: the live source, or the sheet bundled with the deploy. */
export type FactsFrom = "webflow" | "bundled";

export interface CurrentFacts {
  facts: PublicFactSheet;
  from: FactsFrom;
  /** The last load failed, so these facts may be out of date. The logs say why. */
  lastLoadFailed: boolean;
}

export interface LiveFacts {
  current(): Promise<CurrentFacts>;
}

export interface LiveFactsOptions {
  /** The live source, or null to use only the bundled sheet. */
  source: FactSource | null;
  /** The bundled sheet, already validated. Used until the source first loads. */
  bundled: PublicFactSheet;
  /** How long a load is reused before the source is asked again. */
  ttlMs: number;
  /** Labels the warning when a load fails. */
  label: string;
  /** Keeps a background reload running after the response is sent (Vercel's waitUntil). */
  waitUntil?: (promise: Promise<unknown>) => void;
  now?: () => number;
  warn?: (message: string) => void;
}

/**
 * The facts for one client, reloaded from the source at most once per `ttlMs`.
 *
 * Only the first request on a fresh instance waits for the source. After that,
 * an expired copy is still answered from while a reload runs in the background,
 * so a slow CMS never slows a reply. A failed load keeps whatever was in use
 * (the last good load, or the bundled sheet) and waits a full `ttlMs` before
 * trying again, so a Webflow outage or a sheet that fails validation never takes
 * the assistant down. A reload that brings nothing new keeps the same object,
 * so the system prompt isn't rebuilt.
 */
export function liveFacts({
  source,
  bundled,
  ttlMs,
  label,
  waitUntil,
  now = Date.now,
  warn = console.warn,
}: LiveFactsOptions): LiveFacts {
  let state: CurrentFacts = { facts: bundled, from: "bundled", lastLoadFailed: false };
  let expires = -Infinity;
  let loaded = false;
  let loading: Promise<void> | undefined;

  function reload(from: FactSource): Promise<void> {
    return from
      .load()
      .then(
        (facts) => {
          const same = JSON.stringify(facts) === JSON.stringify(state.facts);
          state = { facts: same ? state.facts : facts, from: "webflow", lastLoadFailed: false };
        },
        (error: unknown) => {
          const detail = error instanceof Error ? error.message : String(error);
          warn(`Facts for ${label} didn't load; still using the ${state.from} copy.\n${detail}`);
          state = { ...state, lastLoadFailed: true };
        },
      )
      .then(() => {
        expires = now() + ttlMs;
        loaded = true;
        loading = undefined;
      });
  }

  return {
    async current() {
      if (!source) return state;
      if (!loading && now() >= expires) {
        // Requests that arrive during a load share it.
        loading = reload(source);
        if (loaded) waitUntil?.(loading);
      }
      if (!loaded) await loading;
      return state;
    },
  };
}
