// The agent-readiness checks (portfolio #84). They follow the Calgary niche
// scan's method (portfolio docs/reports/calgary-niche-research.md, section 5):
// static HTML only, read with regexes, so Upland's numbers compare with the
// scan's. One exception: FAQ schema also counts on the FAQ page the homepage
// links to. The scan didn't record FAQ schema, so no comparison depends on it.
// Pure functions: fetching is in ./fetch.ts.

export type Status = "pass" | "fail" | "unknown";

export interface CheckResult {
  id: string;
  name: string;
  status: Status;
  /** Why, in a short sentence a non-developer can read. */
  reason: string;
}

/** What the checks read. A missing file is null. */
export interface SiteSnapshot {
  url: string;
  home: { status: number; html: string };
  robots: { status: number; text: string } | null;
  llms: { status: number; contentType: string; text: string } | null;
  /** The Book or Appointment page the homepage links to, if any. */
  bookPage: { url: string; html: string } | null;
  /** The same-site FAQ page the homepage links to, if any: clinics often keep FAQ schema there. */
  faqPage: { url: string; html: string } | null;
}

/** Self-serve booking tools the scan counted. A plain contact form doesn't count. */
export const BOOKING_TOOLS: Record<string, RegExp> = {
  "Jane App": /janeapp\.com/i,
  Cliniko: /cliniko\.com/i,
  ClinicMaster: /clinicmaster\.com/i,
  GoRendezvous: /gorendezvous\.com/i,
  bookachiro: /bookachiro\.com/i,
  "Wix Bookings": /wix-bookings|bookings\.wixapps\.net/i,
  Checkfront: /checkfront\.com/i,
  Rezgo: /rezgo\.com/i,
  Ventrata: /ventrata\.com/i,
  Zaui: /zaui\.net/i,
  RecallMax: /recallmax\.com/i,
  "oralhealth.app": /oralhealth\.app/i,
  Jobber: /getjobber\.com|clienthub\.getjobber/i,
  "Sky-Quote": /sky-quote/i,
};

/** Crawlers that fetch pages for AI answers and training. Blocking any of these fails the check. */
export const AI_CRAWLERS = ["GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "PerplexityBot", "Google-Extended"];

/**
 * LocalBusiness and the common schema.org subtypes under it (schema.org/LocalBusiness,
 * "More specific Types"), with the medical types a clinic uses.
 */
const LOCAL_BUSINESS_TYPES = new Set(
  [
    "LocalBusiness",
    // Health and beauty, and medical
    "MedicalBusiness",
    "MedicalClinic",
    "MedicalOrganization",
    "Physiotherapy",
    "Physician",
    "Optometric",
    "Podiatric",
    "Pediatric",
    "Psychiatric",
    "PrimaryCare",
    "Obstetric",
    "Dermatology",
    "Hospital",
    "Dentist",
    "Optician",
    "Pharmacy",
    "DiagnosticLab",
    "VeterinaryCare",
    "HealthAndBeautyBusiness",
    "DaySpa",
    "HealthClub",
    "BeautySalon",
    "HairSalon",
    "NailSalon",
    "TattooParlor",
    // Home and construction
    "HomeAndConstructionBusiness",
    "RoofingContractor",
    "GeneralContractor",
    "Electrician",
    "Plumber",
    "HVACBusiness",
    "HousePainter",
    "Locksmith",
    "MovingCompany",
    // Sports, travel and entertainment
    "SportsActivityLocation",
    "ExerciseGym",
    "SportsClub",
    "TravelAgency",
    "TouristInformationCenter",
    "EntertainmentBusiness",
    "LodgingBusiness",
    "Hotel",
    "Campground",
    // Other common local businesses
    "ProfessionalService",
    "LegalService",
    "Attorney",
    "AccountingService",
    "FinancialService",
    "InsuranceAgency",
    "RealEstateAgent",
    "AutomotiveBusiness",
    "AutoRepair",
    "AutoBodyShop",
    "AutoDealer",
    "AutoWash",
    "ChildCare",
    "EmergencyService",
    "FoodEstablishment",
    "Restaurant",
    "Bakery",
    "CafeOrCoffeeShop",
    "BarOrPub",
    "Store",
  ].map((t) => t.toLowerCase()),
);

/** Paths that mean "the whole site" in robots.txt. */
const SITE_WIDE = new Set(["/", "/*", "*"]);

/** The page with scripts, styles and comments removed, so CSS licence years and code don't count. */
function visibleHtml(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ");
}

function text(html: string): string {
  return visibleHtml(html)
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&copy;|&#169;|&#xa9;/gi, "©")
    .replace(/\s+/g, " ");
}

/** Every @type in the page's JSON-LD, including inside @graph and nested objects. */
export function jsonLdTypes(html: string): { types: string[]; invalid: number } {
  const types: string[] = [];
  let invalid = 0;
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    const t = (node as Record<string, unknown>)["@type"];
    if (typeof t === "string") types.push(t);
    if (Array.isArray(t)) t.filter((x) => typeof x === "string").forEach((x) => types.push(x));
    Object.values(node).forEach(walk);
  };
  const blocks = html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi);
  for (const [, body] of blocks) {
    try {
      walk(JSON.parse(body!));
    } catch {
      invalid++;
    }
  }
  return { types, invalid };
}

/** The HTML with comments gone, so commented-out markup doesn't count. Scripts stay. */
const stripComments = (html: string) => html.replace(/<!--[\s\S]*?-->/g, " ");

const isFaqType = (t: string) => /FAQPage$/i.test(t);

/** Whether a page's own JSON-LD marks up an FAQ. */
export const hasFaqSchema = (html: string) => jsonLdTypes(stripComments(html)).types.some(isFaqType);

/**
 * Whether robots.txt keeps a crawler off the whole site. Uses the group that
 * names the crawler, or the * group if none does (RFC 9309). Only a site-wide
 * block counts: "Disallow: /" with no "Allow: /" alongside it.
 */
export function blocksCrawler(robots: string, agent: string): boolean {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = [];
  let current: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const match = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    const value = match[2]!.trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((key === "allow" || key === "disallow") && current) {
      current.rules.push({ allow: key === "allow", path: value });
      lastWasAgent = false;
    } else {
      lastWasAgent = false;
    }
  }
  const named = groups.filter((g) => g.agents.includes(agent.toLowerCase()));
  const applies = named.length > 0 ? named : groups.filter((g) => g.agents.includes("*"));
  const rules = applies.flatMap((g) => g.rules);
  return rules.some((r) => !r.allow && SITE_WIDE.has(r.path)) && !rules.some((r) => r.allow && SITE_WIDE.has(r.path));
}

const result = (id: string, name: string, status: Status, reason: string): CheckResult => ({ id, name, status, reason });

export function runChecks(site: SiteSnapshot, now: Date = new Date()): CheckResult[] {
  const html = site.home.html;
  const visible = visibleHtml(html);
  // Scripts kept (for JSON-LD, script sources and embeds), comments gone.
  const uncommented = stripComments(html);
  const results: CheckResult[] = [];

  results.push(
    /<meta\b[^>]*name\s*=\s*["']?viewport/i.test(visible)
      ? result("viewport", "Viewport", "pass", "Has a viewport tag, so phones get the mobile layout.")
      : result("viewport", "Viewport", "fail", "No viewport tag: phones show the desktop page shrunk down."),
  );

  // The document's own title: in the head, not an <svg><title> in the body.
  const head = visible.split(/<\/head>|<body\b/i)[0]!;
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1]?.trim() ?? "";
  results.push(
    title
      ? result("title", "Page title", "pass", `Title: "${title.replace(/\s+/g, " ").slice(0, 80)}".`)
      : result("title", "Page title", "fail", "The page has no title."),
  );

  results.push(
    /href\s*=\s*["']?tel:/i.test(visible)
      ? result("tel", "Tap-to-call", "pass", "Has a tel: link, so a phone can call in one tap.")
      : result("tel", "Tap-to-call", "fail", "No tel: link: the phone number can't be tapped to call."),
  );

  const years = [...text(html).matchAll(/(?:©|\(c\)|copyright)\s*(?:\d{4}\s*[-–—]\s*)?((?:19|20)\d{2})/gi)].map(
    (m) => Number(m[1]),
  );
  // The local year: UTC turns over hours before midnight in Calgary.
  const thisYear = now.getFullYear();
  if (years.length === 0) {
    results.push(
      result("footer", "Current footer", "unknown", "No © year in the page's HTML (it may be added by JavaScript)."),
    );
  } else {
    const latest = Math.max(...years);
    results.push(
      latest >= thisYear - 1
        ? result("footer", "Current footer", "pass", `The footer says © ${latest}.`)
        : result("footer", "Current footer", "fail", `The footer says © ${latest}: the site looks unmaintained.`),
    );
  }

  // The version can be in the file name (jquery-1.11.1.min.js), a CDN folder
  // (/jquery/1.11.1/), an npm CDN path (jquery@1.12.4) or, only for jquery(.min).js
  // itself, a WordPress query string (jquery.js?ver=1.12.4-wp). A plugin's own
  // ?ver= (jquery.cookie.min.js?ver=1.4.1) isn't jQuery's version.
  const sources = [...uncommented.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)/gi)].map((m) => m[1]!);
  const jqueryVersion = sources
    .filter((src) => /jquery/i.test(src) && !/jquery[.-]?(?:migrate|ui)/i.test(src))
    .map((src) =>
      /jquery-(1\.\d+(?:\.\d+)?)|\/jquery\/(1\.\d+(?:\.\d+)?)\/|jquery@(1\.\d+(?:\.\d+)?)|\/jquery(?:\.min)?\.js\?(?:[^#]*&)?ver=(1\.\d+(?:\.\d+)?)/i.exec(
        src,
      ),
    )
    .find((m) => m !== null)
    ?.slice(1)
    .find(Boolean);
  results.push(
    jqueryVersion
      ? result("jquery", "No old jQuery", "fail", `Loads jQuery ${jqueryVersion}, a version from 2016 or earlier.`)
      : result("jquery", "No old jQuery", "pass", "Doesn't load jQuery 1.x."),
  );

  const tables = (visible.match(/<table\b/gi) ?? []).length;
  results.push(
    tables === 0
      ? result("tables", "No layout tables", "pass", "No <table> on the homepage.")
      : result("tables", "No layout tables", "fail", `${tables} <table> element(s) on the homepage.`),
  );

  const { types, invalid } = jsonLdTypes(uncommented);
  const business = types.find((t) => LOCAL_BUSINESS_TYPES.has(t.replace(/^https?:\/\/schema\.org\//, "").toLowerCase()));
  const broken = invalid > 0 ? ` (${invalid} JSON-LD block(s) didn't parse.)` : "";
  results.push(
    business
      ? result("local-business", "LocalBusiness schema", "pass", `JSON-LD says what the business is: ${business}.${broken}`)
      : result("local-business", "LocalBusiness schema", "fail", `No LocalBusiness-type JSON-LD.${broken}`),
  );
  const faqPage = site.faqPage;
  const faqLd = faqPage && jsonLdTypes(stripComments(faqPage.html));
  const faqBroken = faqLd && faqLd.invalid > 0 ? ` (${faqLd.invalid} JSON-LD block(s) on it didn't parse.)` : "";
  results.push(
    types.some(isFaqType)
      ? result("faq-schema", "FAQ schema", "pass", "JSON-LD marks up an FAQ.")
      : faqPage && faqLd?.types.some(isFaqType)
        ? result("faq-schema", "FAQ schema", "pass", `JSON-LD marks up the FAQ on ${faqPage.url}.`)
        : result(
            "faq-schema",
            "FAQ schema",
            "fail",
            faqPage
              ? `No FAQPage JSON-LD on the homepage or ${faqPage.url}.${faqBroken}`
              : "No FAQPage JSON-LD on the homepage, and no FAQ page linked.",
          ),
  );

  const llms = site.llms;
  const llmsIsText =
    llms !== null &&
    llms.status === 200 &&
    !/html/i.test(llms.contentType) &&
    !/^\s*<(?:!doctype|html)/i.test(llms.text) &&
    llms.text.trim().length > 0;
  results.push(
    llmsIsText
      ? result("llms", "llms.txt", "pass", `Serves /llms.txt (${Buffer.byteLength(llms!.text, "utf8")} bytes).`)
      : result(
          "llms",
          "llms.txt",
          "fail",
          llms?.status === 200
            ? "/llms.txt returns an HTML page or nothing, not a text file."
            : `No /llms.txt${llms ? ` (HTTP ${llms.status})` : ""}.`,
        ),
  );

  // RFC 9309: a missing robots.txt (4xx) allows everything; an unreachable one
  // (5xx) means crawlers assume the whole site is blocked. 429 Too Many Requests
  // is treated like 5xx, as Google's crawler does; the RFC itself groups it with 4xx.
  if (!site.robots || site.robots.status >= 500 || site.robots.status === 429) {
    const why = site.robots ? `returned HTTP ${site.robots.status}` : "couldn't be fetched";
    results.push(
      result("ai-crawlers", "AI crawlers allowed", "unknown", `robots.txt ${why}, so crawlers may treat the site as blocked.`),
    );
  } else if (site.robots.status >= 400) {
    results.push(result("ai-crawlers", "AI crawlers allowed", "pass", "No robots.txt, so nothing is blocked."));
  } else {
    const blocked = AI_CRAWLERS.filter((a) => blocksCrawler(site.robots!.text, a));
    results.push(
      blocked.length === 0
        ? result("ai-crawlers", "AI crawlers allowed", "pass", "robots.txt lets AI crawlers read the site.")
        : result("ai-crawlers", "AI crawlers allowed", "fail", `robots.txt blocks ${blocked.join(", ")}.`),
    );
  }

  const tool = bookingTool(uncommented) ?? (site.bookPage ? bookingTool(site.bookPage.html) : undefined);
  results.push(
    tool
      ? result("booking", "Real booking path", "pass", `Books online through ${tool}.`)
      : result(
          "booking",
          "Real booking path",
          "fail",
          site.bookPage
            ? `No booking tool on the homepage or ${site.bookPage.url}.`
            : "No booking tool on the homepage, and no Book page linked.",
        ),
  );

  return results;
}

export function score(results: CheckResult[]): { passed: number; scored: number } {
  const scored = results.filter((r) => r.status !== "unknown");
  return { passed: scored.filter((r) => r.status === "pass").length, scored: scored.length };
}

/** The host without a leading www., so www.clinic.ca and clinic.ca count as one site. */
export const siteHost = (url: string) => new URL(url).hostname.replace(/^www\./i, "").toLowerCase();

/**
 * Every Book or Appointment link on the page, resolved and de-duplicated, with
 * same-site pages first (by host, ignoring www. and http or https).
 */
export const findBookLinks = (html: string, base: string) => findLinks(html, base, /\bbook|appointment/i);

/** Every FAQ link on the page, the same way: by its address or its words. */
// Letters on either side rule out words like "faqtory"; - _ / and digits are separators.
export const findFaqLinks = (html: string, base: string) =>
  findLinks(html, base, /(?<![a-z])faqs?(?![a-z])|frequently[\s_-]+asked/i);

function findLinks(html: string, base: string, match: RegExp): string[] {
  const found: string[] = [];
  // href quoted either way, or unquoted as minifiers leave it.
  for (const m of visibleHtml(html).matchAll(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'>]+))[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = m[1] ?? m[2] ?? m[3];
    const label = m[4];
    const words = `${href} ${label!.replace(/<[^>]+>/g, " ")}`;
    if (!match.test(words)) continue;
    try {
      const url = new URL(href!, base);
      url.hash = "";
      if ((url.protocol === "https:" || url.protocol === "http:") && !found.includes(url.href)) found.push(url.href);
    } catch {
      // Not a URL; try the next link.
    }
  }
  const home = siteHost(base);
  return [...found.filter((u) => siteHost(u) === home), ...found.filter((u) => siteHost(u) !== home)];
}

/** The booking tool a page (or a booking URL) shows, if any. */
export const bookingTool = (html: string) => Object.entries(BOOKING_TOOLS).find(([, re]) => re.test(html))?.[0];
