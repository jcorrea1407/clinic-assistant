import { bookingTool, findBookLinks, findFaqLinks, hasFaqSchema, siteHost, type SiteSnapshot } from "./checks.js";

// Fetches what the checks read, the way the niche scan did: the homepage
// (following redirects), /robots.txt, /llms.txt and the Book page the homepage
// links to, with a standard desktop browser user agent. It also reads the FAQ
// page the homepage links to, which the scan didn't, for FAQ schema kept there.

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const TIMEOUT_MS = 15_000;
/** Book links tried before giving up, so one odd link doesn't hide the real one. */
const MAX_BOOK_PAGES = 3;
/** FAQ links tried before giving up, as for Book links. */
const MAX_FAQ_PAGES = 3;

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

/**
 * Host, path and query, so www., http or https, a trailing slash and #fragments
 * don't make one page look like two. The query stays: /?page_id=42 isn't the homepage.
 */
function pageKey(u: string): string {
  const url = new URL(u);
  return `${siteHost(u)}${url.pathname.replace(/\/+$/, "")}${url.search}`;
}

const samePage = (a: string, b: string) => pageKey(a) === pageKey(b);

/** The links with repeats of one page (/faq, /faq/, www.…/faq) dropped, first kept. */
function onePerPage(links: string[]): string[] {
  const seen = new Set<string>();
  return links.filter((u) => !seen.has(pageKey(u)) && seen.add(pageKey(u)));
}

/**
 * The Book links in order (same-site first) until one shows a booking tool.
 * An off-site link is judged by its address; only same-site pages are fetched.
 */
async function findBookPage(homeUrl: string, homeHtml: string, fetchFn: Fetch): Promise<SiteSnapshot["bookPage"]> {
  const host = siteHost(homeUrl);
  let bookPage: SiteSnapshot["bookPage"] = null;
  for (const link of onePerPage(findBookLinks(homeHtml, homeUrl)).slice(0, MAX_BOOK_PAGES)) {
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
    if (bookingTool(candidate.html)) return candidate;
  }
  return bookPage;
}

/**
 * The same-site FAQ links in order until one has FAQPage markup; failing that,
 * the first that loaded, so the report can name it. An off-site FAQ, or a link
 * that lands back on the homepage (#faq, or a redirect), isn't this site's FAQ page.
 */
async function findFaqPage(homeUrl: string, homeHtml: string, fetchFn: Fetch): Promise<SiteSnapshot["faqPage"]> {
  const host = siteHost(homeUrl);
  const isOwnPage = (u: string) => siteHost(u) === host && !samePage(u, homeUrl);
  let faqPage: SiteSnapshot["faqPage"] = null;
  for (const link of onePerPage(findFaqLinks(homeHtml, homeUrl).filter(isOwnPage)).slice(0, MAX_FAQ_PAGES)) {
    const page = await optional(link, fetchFn);
    // Only an HTML page counts: an FAQ link can point at a PDF or an image.
    if (!page || page.status >= 400 || !isOwnPage(page.url) || !/html/i.test(page.contentType)) continue;
    const candidate = { url: link, html: page.text };
    faqPage ??= candidate;
    if (hasFaqSchema(page.text)) return candidate;
  }
  return faqPage;
}

export async function snapshot(input: string, fetchFn: Fetch = fetch): Promise<SiteSnapshot> {
  const home = await fetchHome(input, fetchFn);
  if (CHALLENGE.test(home.text) || ((home.status === 403 || home.status === 503) && /cloudflare|captcha/i.test(home.text))) {
    throw new SiteUnreachableError(`${home.url} returned a bot check (HTTP ${home.status}), so it can't be scored.`);
  }
  if (home.status >= 400) throw new SiteUnreachableError(`${home.url} returned HTTP ${home.status}.`);

  // robots.txt and llms.txt live at the root of the site the homepage ended up on.
  // The Book and FAQ pages don't depend on each other, so everything runs at once.
  const origin = new URL(home.url).origin;
  const [robots, llms, bookPage, faqPage] = await Promise.all([
    optional(`${origin}/robots.txt`, fetchFn),
    optional(`${origin}/llms.txt`, fetchFn),
    findBookPage(home.url, home.text, fetchFn),
    // FAQ schema on the homepage already passes, so there's nothing to look for.
    hasFaqSchema(home.text) ? null : findFaqPage(home.url, home.text, fetchFn),
  ]);

  return {
    url: home.url,
    home: { status: home.status, html: home.text },
    robots: robots && { status: robots.status, text: robots.text },
    llms: llms && { status: llms.status, contentType: llms.contentType, text: llms.text },
    bookPage,
    faqPage,
  };
}
