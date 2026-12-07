import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { Readable } from "node:stream";
import * as esbuild from "esbuild";
import { widgetBuild } from "./widget-build.js";

// A local stand-in for Vercel: serves public/ (with widget.js rebuilt on every
// change) and dev/ (the test page, which never deploys), and runs the api/
// handlers. Open http://localhost:3000/demo.html.
//
//   npm run dev
//
// Chat calls the real model, so it needs the provider's key in .env, like
// `npm run try`. Handoffs are printed, not emailed (MAIL_LOG_ONLY=1).

try {
  process.loadEnvFile(".env");
} catch {
  // No .env: the SDKs fall back to the environment.
}
process.env.MAIL_LOG_ONLY ??= "1";

const port = Number(process.env.PORT ?? 3000);
/** Looked up in order. dev/ isn't under public/, so Vercel never serves it. */
const staticDirs = [resolve("public"), resolve("dev")];

const routes: Record<string, () => Promise<{ default: { fetch(request: Request): Promise<Response> } }>> = {
  "/api/chat": () => import("../api/chat.js"),
  "/api/handoff": () => import("../api/handoff.js"),
  "/api/health": () => import("../api/health.js"),
  "/api/widget": () => import("../api/widget.js"),
};

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
};

async function toRequest(req: IncomingMessage): Promise<Request> {
  const url = `http://${req.headers.host ?? `localhost:${port}`}${req.url ?? "/"}`;
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers.set(key, value);
    else if (Array.isArray(value)) headers.set(key, value.join(", "));
  }
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  return new Request(url, {
    method: req.method,
    headers,
    body: hasBody ? (Readable.toWeb(req) as ReadableStream<Uint8Array>) : undefined,
    // Node needs this for a streamed request body.
    ...(hasBody ? { duplex: "half" } : {}),
  } as RequestInit);
}

async function send(res: ServerResponse, response: Response): Promise<void> {
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (!response.body) return void res.end();
  const reader = response.body.getReader();
  // The browser went away (a new chat, a reload): stop the model stream, as Vercel does.
  res.on("close", () => void reader.cancel().catch(() => {}));
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done || res.destroyed) break;
      res.write(value);
    }
  } finally {
    res.end();
  }
}

function serveStatic(pathname: string, res: ServerResponse): void {
  const file = staticDirs
    .map((dir) => ({ dir, file: normalize(join(dir, pathname === "/" ? "index.html" : pathname)) }))
    .find(({ dir, file }) => file.startsWith(dir) && existsSync(file) && statSync(file).isFile())?.file;
  if (!file) {
    res.writeHead(404).end("Not found");
    return;
  }
  res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
  createReadStream(file).pipe(res);
}

const context = await esbuild.context({ ...widgetBuild, minify: false, sourcemap: "inline" });
await context.watch();

createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url ?? "/", "http://localhost");
    const route = routes[pathname];
    if (route) {
      const handler = (await route()).default;
      await send(res, await handler.fetch(await toRequest(req)));
    } else {
      serveStatic(pathname, res);
    }
  } catch (error) {
    console.error(error);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
}).listen(port, () => console.log(`clinic-assistant dev server: http://localhost:${port}/demo.html`));
