import { bookingTool, findBookLinks, findFaqLinks, siteHost, type SiteSnapshot } from "./checks.js";

// Fetches what the checks read, the way the niche scan did: the homepage
// (following redirects), /robots.txt, /llms.txt and the Book page the homepage
// links to, with a standard desktop browser user agent. It also reads the FAQ
// page the homepage links to, which the scan didn't, for FAQ schema kept there.

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const TIMEOUT_MS = 15_000;
/** Book links tried before giving up, so one odd link doesn't hide the real one. */
const MAX_BOOK_PAGES = 3;
/** FAQ links tried before giving up. */
const MAX_FAQ_PAGES = 2;

/**
 * Challenge pages that can come back with a 2xx status (SiteGround, Cloudflare).
 * Not Cloudflare's /cdn-cgi/challenge-platform/scripts/jsd script on its own:
 * Bot Fight Mode adds that to ordinary pages.
 */
const CHALLENGE = /sgcaptcha|<title>\s*Just a moment\.\.\.\s*<\/title>|Attention Required! \| Cloudflare|cf-chl-|id=["']?challenge-form/i;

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

function parseInput(input: string): { url: URL; schemeGiven: boolean } {
  const schemeGiven = /^https?:\/\//i.test(input);
  try {
    const url = new URL(schemeGiven ? input : `https://${input}`);
    if (!url.hostname.includes(".")) throw new Error("no dot in the host");
    return { url, schemeGiven };
  } catch {
    throw new SiteUnreachableError(`"${input}" isn't a website address. Try something like example.com.`);
  }
}

async function fetchHome(input: string, fetchFn: Fetch) {
  const { url, schemeGiven } = parseInput(input);
  try {
    return await get(url.href, fetchFn);
  } catch (error) {
    // Small-business sites without a certificate only answer on http.
    if (!schemeGiven) {
      const plain = new URL(url.href);
      plain.protocol = "http:";
      try {
        return await get(plain.href, fetchFn);
      } catch {
        // Report the https failure below.
      }
    }
    throw new SiteUnreachableError(`Couldn't reach ${url.href}: ${error instanceof Error ? error.message : error}`);
  }
}

export async function snapshot(input: string, fetchFn: Fetch = fetch): Promise<SiteSnapshot> {
  const home = await fetchHome(input, fetchFn);
  if (CHALLENGE.test(home.text) || ((home.status === 403 || home.status === 503) && /cloudflare|captcha/i.test(home.text))) {
    throw new SiteUnreachableError(`${home.url} returned a bot check (HTTP ${home.status}), so it can't be scored.`);
  }
  if (home.status >= 400) throw new SiteUnreachableError(`${home.url} returned HTTP ${home.status}.`);

  // robots.txt and llms.txt live at the root of the site the homepage ended up on.
  const origin = new URL(home.url).origin;
  const [robots, llms] = await Promise.all([optional(`${origin}/robots.txt`, fetchFn), optional(`${origin}/llms.txt`, fetchFn)]);

  // Try the Book links in order (same-site first) until one shows a booking tool.
  // An off-site link is judged by its address; only same-site pages are fetched.
  let bookPage: SiteSnapshot["bookPage"] = null;
  const host = siteHost(home.url);
  for (const link of findBookLinks(home.text, home.url).slice(0, MAX_BOOK_PAGES)) {
    let candidate: SiteSnapshot["bookPage"] = null;
    if (siteHost(link) === host) {
      const page = await optional(link, fetchFn);
      // A Book link can redirect straight to the booking tool, so its final URL counts too.
      if (page && page.status < 400) candidate = { url: link, html: `${page.url}\n${page.text}` };
    } else {
      candidate = { url: link, html: link };
    }
    if (!candidate) continue;
    bookPage ??= candidate;
    if (bookingTool(candidate.html)) {
      bookPage = candidate;
      break;
    }
  }

  // The first same-site FAQ page that loads. An off-site FAQ isn't this site's
  // markup, and a link back to the homepage (#faq) adds nothing.
  let faqPage: SiteSnapshot["faqPage"] = null;
  const faqLinks = findFaqLinks(home.text, home.url).filter((u) => siteHost(u) === host && u !== home.url);
  for (const link of faqLinks.slice(0, MAX_FAQ_PAGES)) {
    const page = await optional(link, fetchFn);
    if (page && page.status < 400) {
      faqPage = { url: link, html: page.text };
      break;
    }
  }

  return {
    url: home.url,
    home: { status: home.status, html: home.text },
    robots: robots && { status: robots.status, text: robots.text },
    llms: llms && { status: llms.status, contentType: llms.contentType, text: llms.text },
    bookPage,
    faqPage,
  };
}
