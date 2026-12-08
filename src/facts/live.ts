import type { PublicFactSheet } from "./schema.js";
import type { FactSource } from "./source.js";

/** Where the facts in use came from: the live source, or the sheet bundled with the deploy. */
export type FactsFrom = "webflow" | "bundled";

export interface CurrentFacts {
  facts: PublicFactSheet;
  from: FactsFrom;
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
  now?: () => number;
  warn?: (message: string) => void;
}

/**
 * The facts for one client, reloaded from the source at most once per `ttlMs`.
 * A failed load keeps whatever was in use (the last good load, or the bundled
 * sheet) and waits a full `ttlMs` before trying again, so a Webflow outage or a
 * sheet that fails validation never takes the assistant down.
 */
export function liveFacts({
  source,
  bundled,
  ttlMs,
  label,
  now = Date.now,
  warn = console.warn,
}: LiveFactsOptions): LiveFacts {
  let state: CurrentFacts = { facts: bundled, from: "bundled" };
  let expires = -Infinity;
  let loading: Promise<CurrentFacts> | undefined;

  return {
    current() {
      if (!source || now() < expires) return Promise.resolve(state);
      // Requests that arrive during a load share it.
      loading ??= source
        .load()
        .then(
          (facts) => {
            state = { facts, from: "webflow" };
          },
          (error: unknown) => {
            const detail = error instanceof Error ? error.message : String(error);
            warn(`Facts for ${label} didn't load; still using the ${state.from} copy.\n${detail}`);
          },
        )
        .then(() => {
          expires = now() + ttlMs;
          loading = undefined;
          return state;
        });
      return loading;
    },
  };
}
