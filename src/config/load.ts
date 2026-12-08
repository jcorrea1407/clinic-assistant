import { z } from "zod";
import { clientRegistry } from "../../clients/index.js";
import { liveFacts, type FactsFrom, type LiveFacts } from "../facts/live.js";
import type { PublicFactSheet } from "../facts/schema.js";
import { parseFactSheet } from "../facts/source.js";
import { webflowSource } from "../facts/webflow.js";
import { ClientConfigSchema, type ClientConfig } from "./schema.js";

export interface LoadedClient {
  config: ClientConfig;
  facts: PublicFactSheet;
  /** "bundled" for a Webflow client means the CMS couldn't be used and the fallback copy is answering. */
  factsFrom: FactsFrom;
  /** The last CMS load failed, so the facts may be out of date. */
  factsLoadFailed: boolean;
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

/** How long CMS facts are reused before Webflow is asked again (portfolio #82). */
export const CMS_TTL_MS = 5 * 60 * 1000;

function bundledSheet(config: ClientConfig): unknown {
  switch (config.facts.kind) {
    case "local-json":
      return config.facts.data;
    case "webflow":
      return config.facts.fallback;
  }
}

function labelOf(raw: unknown, index: number): string {
  if (raw && typeof raw === "object" && "id" in raw && typeof raw.id === "string") return raw.id;
  return `client #${index + 1}`;
}

/**
 * Validates one client's config and its bundled fact sheet. Throws ConfigError.
 * Never calls Webflow, so a deploy doesn't depend on the CMS.
 */
export async function loadClient(raw: unknown, index = 0): Promise<LoadedClient> {
  const label = labelOf(raw, index);
  const parsed = ClientConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ConfigError(`Config for ${label} is invalid:\n${z.prettifyError(parsed.error)}`);
  }
  try {
    const facts = parseFactSheet(bundledSheet(parsed.data));
    return { config: parsed.data, facts, factsFrom: "bundled", factsLoadFailed: false };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`Fact sheet for ${label} is invalid:\n${detail}`, { cause: error });
  }
}

/** Validates every client. Reports all failures at once, not just the first. */
export async function loadAllClients(raws: readonly unknown[] = clientRegistry): Promise<LoadedClient[]> {
  const results = await Promise.allSettled(raws.map((raw, i) => loadClient(raw, i)));
  const failures = results.flatMap((r) => (r.status === "rejected" ? [String(r.reason?.message ?? r.reason)] : []));
  if (failures.length > 0) throw new ConfigError(failures.join("\n\n"));

  const clients = results.map((r) => (r as PromiseFulfilledResult<LoadedClient>).value);
  const ids = new Set<string>();
  for (const { config } of clients) {
    if (ids.has(config.id)) throw new ConfigError(`Two clients share the id "${config.id}"`);
    ids.add(config.id);
  }
  return clients;
}

type Env = Record<string, string | undefined>;

/** A loaded client's facts, kept current from its live source if it has one. */
export function liveFactsFor({ config, facts }: LoadedClient, env: Env = process.env): LiveFacts {
  let source = null;
  if (config.facts.kind === "webflow") {
    const token = env[config.facts.tokenEnv];
    if (token) {
      source = webflowSource({ collections: config.facts.collections, token, clinic: config.name });
    } else {
      console.warn(`${config.facts.tokenEnv} isn't set, so ${config.id} answers from its bundled fact sheet.`);
    }
  }
  return liveFacts({ source, bundled: facts, ttlMs: CMS_TTL_MS, label: config.id, waitUntil: vercelWaitUntil });
}

/**
 * Vercel's waitUntil, which keeps a background reload alive after the response
 * is sent. It's read from the request context Vercel puts on globalThis (as its
 * @vercel/functions package does); outside Vercel it's absent and the reload
 * simply runs on.
 */
function vercelWaitUntil(promise: Promise<unknown>): void {
  const context = (globalThis as Record<symbol, unknown>)[Symbol.for("@vercel/request-context")] as
    | { get?: () => { waitUntil?: (p: Promise<unknown>) => void } | undefined }
    | undefined;
  context?.get?.()?.waitUntil?.(promise);
}

let cached: Promise<{ config: ClientConfig; live: LiveFacts }[]> | undefined;

/**
 * The clients for this function instance, each with its current facts. The
 * configs are validated once (the build already did); a Webflow client's facts
 * are reloaded from the CMS at most every CMS_TTL_MS. Only a fresh instance's
 * first request waits for Webflow; later reloads run in the background.
 */
export async function getClients(): Promise<LoadedClient[]> {
  cached ??= loadAllClients()
    .then((clients) => clients.map((client) => ({ config: client.config, live: liveFactsFor(client) })))
    .catch((error: unknown) => {
      cached = undefined;
      throw error;
    });
  const clients = await cached;
  return Promise.all(
    clients.map(async ({ config, live }) => {
      const { facts, from, lastLoadFailed } = await live.current();
      return { config, facts, factsFrom: from, factsLoadFailed: lastLoadFailed };
    }),
  );
}
