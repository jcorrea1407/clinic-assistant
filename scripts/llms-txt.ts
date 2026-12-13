import { mkdir, writeFile } from "node:fs/promises";
import { loadAllClients, liveFactsFor } from "../src/config/load.js";
import { MAX_BYTES, renderLlmsTxt } from "../src/llms/render.js";

// Writes a client's llms.txt to out/<client>/llms.txt (portfolio #75). Webflow
// only takes an uploaded file, so a person uploads it: see "llms.txt" in the README.
//
//   npm run llms -- upland          from the bundled fact sheet
//   npm run llms -- upland --live   from the Webflow CMS (needs the client's token)

try {
  process.loadEnvFile(".env");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

const args = process.argv.slice(2);
const live = args.includes("--live");
const id = args.find((a) => !a.startsWith("--"));
const unknown = args.filter((a) => a !== "--live" && a !== id);
if (unknown.length > 0) {
  console.error(`Unknown argument(s): ${unknown.join(" ")}. Usage: npm run llms -- <client> [--live]`);
  process.exit(1);
}

const clients = await loadAllClients();
const client = clients.find((c) => c.config.id === id);
if (!client) {
  console.error(`Usage: npm run llms -- <client> [--live]\nClients: ${clients.map((c) => c.config.id).join(", ")}`);
  process.exit(1);
}

let facts = client.facts;
if (live && client.config.facts.kind !== "webflow") {
  console.error(`${client.config.id} has no live source: its facts are bundled. Drop --live.`);
  process.exit(1);
}
if (live) {
  const current = await liveFactsFor(client).current();
  if (current.from !== "webflow" || current.lastLoadFailed) {
    console.error("Couldn't read the CMS, so nothing was written. Check the token, or drop --live.");
    process.exit(1);
  }
  facts = current.facts;
}

const site = client.config.site;
if (site && new URL(site.url).hostname.endsWith(".webflow.io")) {
  console.warn(`Note: links point at ${site.url}, a webflow.io staging address. Change site.url before uploading to a live site.`);
}
if (!live && client.config.facts.kind === "webflow") {
  console.warn("Note: written from the bundled fact sheet, which can drift from the CMS. Use --live for the file you upload.");
}

const text = renderLlmsTxt(facts, site);
const bytes = Buffer.byteLength(text, "utf8");
if (bytes > MAX_BYTES) {
  console.error(`llms.txt is ${bytes} bytes, over the ${MAX_BYTES} limit. Nothing was written.`);
  process.exit(1);
}

const path = `out/${client.config.id}/llms.txt`;
await mkdir(`out/${client.config.id}`, { recursive: true });
await writeFile(path, text, "utf8");
console.log(`✓ ${path}: ${bytes} bytes from the ${live ? "CMS" : "bundled fact sheet"}`);
