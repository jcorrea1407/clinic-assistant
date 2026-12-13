import { findBookLink, type SiteSnapshot } from "./checks.js";

// Fetches what the checks read, the way the niche scan did: the homepage
// (following redirects), /robots.txt, /llms.txt and the Book page the homepage
// links to, with a standard desktop browser user agent.

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const TIMEOUT_MS = 15_000;

export class SiteUnreachableError extends Error {
  override name = "SiteUnreachableError";
}

type Fetch = typeof fetch;

async function get(url: string, fetchFn: Fetch) {
  const response = await fetchFn(url, {
    headers: { "user-agent": USER_AGENT, accept: "text/html,text/plain,*/*" },
    redirect: "follow",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return {
    status: response.status,
    url: response.url || url,
    contentType: response.headers.get("content-type") ?? "",
    text: await response.text(),
  };
}

/** A file that may be missing: null if it can't be fetched at all. */
async function optional(url: string, fetchFn: Fetch) {
  try {
    return await get(url, fetchFn);
  } catch {
    return null;
  }
}

export async function snapshot(input: string, fetchFn: Fetch = fetch): Promise<SiteSnapshot> {
  const start = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);

  let home;
  try {
    home = await get(start.href, fetchFn);
  } catch (error) {
    throw new SiteUnreachableError(`Couldn't reach ${start.href}: ${error instanceof Error ? error.message : error}`);
  }
  if (home.status === 403 || home.status === 503) {
    if (/cloudflare|challenge|captcha/i.test(home.text)) {
      throw new SiteUnreachableError(`${start.href} returned a bot check (HTTP ${home.status}), so it can't be scored.`);
    }
  }
  if (home.status >= 400) throw new SiteUnreachableError(`${start.href} returned HTTP ${home.status}.`);

  // robots.txt and llms.txt live at the root of the site the homepage ended up on.
  const origin = new URL(home.url).origin;
  const [robots, llms] = await Promise.all([optional(`${origin}/robots.txt`, fetchFn), optional(`${origin}/llms.txt`, fetchFn)]);

  const bookUrl = findBookLink(home.text, home.url);
  let bookPage = null;
  // An off-site booking link is checked as it is; only a same-site page is fetched.
  if (bookUrl && new URL(bookUrl).origin === origin) {
    const page = await optional(bookUrl, fetchFn);
    if (page && page.status < 400) bookPage = { url: bookUrl, html: page.text };
  } else if (bookUrl) {
    bookPage = { url: bookUrl, html: bookUrl };
  }

  return {
    url: home.url,
    home: { status: home.status, html: home.text },
    robots: robots && { status: robots.status, text: robots.text },
    llms: llms && { status: llms.status, contentType: llms.contentType, text: llms.text },
    bookPage,
  };
}
