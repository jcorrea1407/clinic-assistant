import { describe, expect, it } from "vitest";
import { blocksCrawler, findBookLinks, findFaqLinks, jsonLdTypes, runChecks, score, type SiteSnapshot } from "../src/checker/checks.js";
import { SiteUnreachableError, snapshot } from "../src/checker/fetch.js";

const NOW = new Date("2026-12-13T12:00:00Z");

const ld = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;

/** A site that passes everything. Each test breaks one thing. */
const GOOD_HOME = `<!doctype html><html><head>
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Good Clinic · Calgary</title>
${ld({ "@context": "https://schema.org", "@graph": [{ "@type": "MedicalClinic", name: "Good" }, { "@type": "FAQPage" }] })}
<script src="/js/jquery-3.7.1.min.js"></script>
</head><body>
<a href="tel:+14035550142">Call</a> <a href="/book">Book now</a>
<footer>&copy; 2026 Good Clinic</footer></body></html>`;

const good = (overrides: Partial<SiteSnapshot> = {}): SiteSnapshot => ({
  url: "https://good.example/",
  home: { status: 200, html: GOOD_HOME },
  robots: { status: 200, text: "User-agent: *\nDisallow: /admin\n" },
  llms: { status: 200, contentType: "text/plain; charset=utf-8", text: "# Good Clinic\n" },
  bookPage: { url: "https://good.example/book", html: '<iframe src="https://good.janeapp.com/"></iframe>' },
  faqPage: null,
  ...overrides,
});

const statusOf = (site: SiteSnapshot, id: string) => runChecks(site, NOW).find((r) => r.id === id)!.status;
const home = (html: string) => ({ home: { status: 200, html } });

describe("runChecks", () => {
  it("passes a good site on all 11 checks", () => {
    const results = runChecks(good(), NOW);
    expect(results.map((r) => r.id)).toEqual([
      "viewport",
      "title",
      "tel",
      "footer",
      "jquery",
      "tables",
      "local-business",
      "faq-schema",
      "llms",
      "ai-crawlers",
      "booking",
    ]);
    expect(results.filter((r) => r.status !== "pass")).toEqual([]);
    expect(score(results)).toEqual({ passed: 11, scored: 11 });
  });

  it("fails a page with no viewport, title or tel: link", () => {
    const site = good(home(GOOD_HOME.replace(/<meta name="viewport"[^>]*>/, "").replace(/<title>.*<\/title>/, "<title> </title>").replace(/tel:/, "mailto:")));
    expect(statusOf(site, "viewport")).toBe("fail");
    expect(statusOf(site, "title")).toBe("fail");
    expect(statusOf(site, "tel")).toBe("fail");
  });

  it("reads the latest © year, ignores years in CSS and scripts, and leaves no year unscored", () => {
    expect(statusOf(good(home(GOOD_HOME.replace("2026", "2019"))), "footer")).toBe("fail");
    expect(statusOf(good(home(GOOD_HOME.replace("&copy; 2026", "© 2018–2025"))), "footer")).toBe("pass");
    const cssOnly = GOOD_HOME.replace("&copy; 2026 Good Clinic", "").replace("</head>", "<style>/* (c) 2015 animate.css */</style></head>");
    const site = good(home(cssOnly));
    expect(statusOf(site, "footer")).toBe("unknown");
    expect(score(runChecks(site, NOW))).toEqual({ passed: 10, scored: 10 });
  });

  it("flags jQuery 1.x and layout tables", () => {
    const site = good(home(GOOD_HOME.replace("jquery-3.7.1", "jquery-1.11.1").replace("<footer>", "<table><tr><td></td></tr></table><footer>")));
    expect(statusOf(site, "jquery")).toBe("fail");
    expect(statusOf(site, "tables")).toBe("fail");
  });

  it("needs a LocalBusiness-type and an FAQPage in the JSON-LD", () => {
    const site = good(home(GOOD_HOME.replace(/<script type="application\/ld\+json">.*?<\/script>/, ld({ "@type": "WebSite" }))));
    expect(statusOf(site, "local-business")).toBe("fail");
    expect(statusOf(site, "faq-schema")).toBe("fail");
  });

  it("doesn't count an HTML page or a 404 as llms.txt", () => {
    expect(statusOf(good({ llms: { status: 404, contentType: "text/html", text: "Not found" } }), "llms")).toBe("fail");
    expect(statusOf(good({ llms: { status: 200, contentType: "text/html", text: "<!doctype html><p>Home</p>" } }), "llms")).toBe("fail");
    expect(statusOf(good({ llms: null }), "llms")).toBe("fail");
  });

  it("fails when robots.txt blocks an AI crawler, and passes with no robots.txt", () => {
    expect(statusOf(good({ robots: { status: 200, text: "User-agent: *\nDisallow: /\n" } }), "ai-crawlers")).toBe("fail");
    expect(statusOf(good({ robots: { status: 200, text: "User-agent: GPTBot\nDisallow: /\n" } }), "ai-crawlers")).toBe("fail");
    expect(statusOf(good({ robots: { status: 200, text: "User-agent: Bytespider\nDisallow: /\n" } }), "ai-crawlers")).toBe("pass");
    expect(statusOf(good({ robots: { status: 404, text: "" } }), "ai-crawlers")).toBe("pass");
    // Rate-limited isn't missing: crawlers treat 429 like an unreachable robots.txt.
    expect(statusOf(good({ robots: { status: 429, text: "" } }), "ai-crawlers")).toBe("unknown");
  });

  it("needs a booking tool on the homepage or the Book page; a contact form doesn't count", () => {
    expect(statusOf(good({ bookPage: { url: "https://good.example/book", html: "<form>Request an appointment</form>" } }), "booking")).toBe("fail");
    expect(statusOf(good({ bookPage: null }), "booking")).toBe("fail");
    const onHome = good({ ...home(GOOD_HOME.replace("</body>", '<a href="https://good.cliniko.com/bookings">x</a></body>')), bookPage: null });
    expect(statusOf(onHome, "booking")).toBe("pass");
  });

  it("finds FAQ schema on the homepage or the FAQ page it links to", () => {
    const noFaqHome = home(GOOD_HOME.replace(', { "@type": "FAQPage" }', "").replace(',{"@type":"FAQPage"}', ""));
    const faqPage = (html: string) => ({ faqPage: { url: "https://good.example/faq", html } });
    const check = (site: SiteSnapshot) => runChecks(site, NOW).find((r) => r.id === "faq-schema")!;

    expect(check(good({ ...noFaqHome })).reason).toBe("No FAQPage JSON-LD on the homepage, and no FAQ page linked.");
    expect(check(good({ ...noFaqHome, ...faqPage(ld({ "@type": "FAQPage", mainEntity: [] })) }))).toMatchObject({
      status: "pass",
      reason: "JSON-LD marks up the FAQ on https://good.example/faq.",
    });
    const unmarked = check(good({ ...noFaqHome, ...faqPage("<details>Do I need a referral?</details>") }));
    expect(unmarked).toMatchObject({ status: "fail", reason: "No FAQPage JSON-LD on the homepage or https://good.example/faq." });
    const broken = check(good({ ...noFaqHome, ...faqPage('<script type="application/ld+json">{"@type":"FAQPage",}</script>') }));
    expect(broken.reason).toBe("No FAQPage JSON-LD on the homepage or https://good.example/faq. (1 JSON-LD block(s) on it didn't parse.)");
    // Commented-out markup doesn't count, as on the homepage.
    expect(check(good({ ...noFaqHome, ...faqPage(`<!-- ${ld({ "@type": "FAQPage" })} -->`) })).status).toBe("fail");
  });
});

describe("blocksCrawler", () => {
  it("uses the crawler's own group over *", () => {
    const robots = "User-agent: *\nDisallow: /\n\nUser-agent: GPTBot\nAllow: /\n";
    expect(blocksCrawler(robots, "GPTBot")).toBe(false);
    expect(blocksCrawler(robots, "ClaudeBot")).toBe(true);
  });

  it("reads several user-agents in one group, comments and odd case", () => {
    const robots = "# hi\nuser-agent: ClaudeBot\nUser-Agent: GPTBot  # bots\nDISALLOW: /\n";
    expect(blocksCrawler(robots, "gptbot")).toBe(true);
    expect(blocksCrawler(robots, "ClaudeBot")).toBe(true);
    expect(blocksCrawler(robots, "PerplexityBot")).toBe(false);
  });

  it("only counts a site-wide block", () => {
    expect(blocksCrawler("User-agent: *\nDisallow: /private\n", "GPTBot")).toBe(false);
    expect(blocksCrawler("User-agent: *\nDisallow:\n", "GPTBot")).toBe(false);
  });
});

describe("jsonLdTypes", () => {
  it("collects types from arrays, @graph and nested objects, and counts broken blocks", () => {
    const html = ld([{ "@type": ["LocalBusiness", "Physiotherapy"], address: { "@type": "PostalAddress" } }]) + '<script type="application/ld+json">{oops</script>';
    expect(jsonLdTypes(html)).toEqual({ types: ["LocalBusiness", "Physiotherapy", "PostalAddress"], invalid: 1 });
  });
});

describe("findBookLinks", () => {
  it("finds Book or Appointment links, resolves them, and puts same-site ones first", () => {
    const html =
      '<a href="https://google.com/reserve">Book</a><a href="/about">About</a>' +
      '<a href="http://x.example/visit#top"><span>Book an appointment</span></a><a href="mailto:a@b.c">Book by email</a>';
    expect(findBookLinks(html, "https://www.x.example/")).toEqual(["http://x.example/visit", "https://google.com/reserve"]);
  });
});

describe("findFaqLinks", () => {
  it("finds FAQ links by address or words, and not other questions", () => {
    const html =
      '<a href="/faq">Help</a><a href="/patients">Frequently asked questions</a>' +
      '<a href="/faqs/">FAQs</a><a href="/contact">Questions? Contact us</a><a href="/faqtory">x</a>' +
      '<a href="/patient_faqs/">Patient questions</a>';
    expect(findFaqLinks(html, "https://x.example/")).toEqual([
      "https://x.example/faq",
      "https://x.example/patients",
      "https://x.example/faqs/",
      "https://x.example/patient_faqs/",
    ]);
  });
});

describe("review fixes", () => {
  it("finds jQuery 1.x in a CDN folder or a WordPress query string, not in a comment", () => {
    const cdn = '<script src="https://ajax.googleapis.com/ajax/libs/jquery/1.11.1/jquery.min.js"></script>';
    const wp = "<script src='/wp-includes/js/jquery/jquery.js?ver=1.12.4-wp'></script>";
    const commented = '<!-- <script src="/js/jquery-1.8.0.js"></script> -->';
    expect(statusOf(good(home(GOOD_HOME.replace("</head>", `${cdn}</head>`))), "jquery")).toBe("fail");
    expect(statusOf(good(home(GOOD_HOME.replace("</head>", `${wp}</head>`))), "jquery")).toBe("fail");
    expect(statusOf(good(home(GOOD_HOME.replace("</head>", `${commented}</head>`))), "jquery")).toBe("pass");
  });

  it("counts any common LocalBusiness subtype", () => {
    const plumber = GOOD_HOME.replace('"MedicalClinic"', '"Plumber"');
    expect(statusOf(good(home(plumber)), "local-business")).toBe("pass");
  });

  it("treats Disallow: /* as a site-wide block", () => {
    expect(blocksCrawler("User-agent: GPTBot\nDisallow: /*\n", "GPTBot")).toBe(true);
  });

  it("leaves an unreadable robots.txt unscored", () => {
    expect(statusOf(good({ robots: { status: 503, text: "" } }), "ai-crawlers")).toBe("unknown");
    expect(statusOf(good({ robots: null }), "ai-crawlers")).toBe("unknown");
  });

  it("ignores a commented-out viewport and an svg title in the body", () => {
    const html = GOOD_HOME.replace(/<meta name="viewport"[^>]*>/, (m) => `<!-- ${m} -->`)
      .replace(/<title>.*<\/title>/, "")
      .replace("<body>", "<body><svg><title>Logo</title></svg>");
    expect(statusOf(good(home(html)), "viewport")).toBe("fail");
    expect(statusOf(good(home(html)), "title")).toBe("fail");
  });

  it("doesn't read a jQuery plugin's version as jQuery's, and finds jquery@1.x", () => {
    const plugin = '<script src="/plugins/woocommerce/assets/js/jquery-cookie/jquery.cookie.min.js?ver=1.4.1"></script>';
    const npm = '<script src="https://cdn.jsdelivr.net/npm/jquery@1.12.4/dist/jquery.min.js"></script>';
    expect(statusOf(good(home(GOOD_HOME.replace("</head>", `${plugin}</head>`))), "jquery")).toBe("pass");
    expect(statusOf(good(home(GOOD_HOME.replace("</head>", `${npm}</head>`))), "jquery")).toBe("fail");
  });

  it("counts medical subtypes like Optometric", () => {
    expect(statusOf(good(home(GOOD_HOME.replace('"MedicalClinic"', '"Optometric"'))), "local-business")).toBe("pass");
  });

  it("ignores JSON-LD and booking links inside comments", () => {
    const html = GOOD_HOME.replace(/<script type="application\/ld\+json">.*?<\/script>/, (m) => `<!-- ${m} -->`).replace(
      "</body>",
      '<!-- <a href="https://x.janeapp.com">Book</a> --></body>',
    );
    const site = good({ ...home(html), bookPage: null });
    expect(statusOf(site, "local-business")).toBe("fail");
    expect(statusOf(site, "booking")).toBe("fail");
  });

  it("finds an unquoted Book link", () => {
    expect(findBookLinks("<a href=/book>Book now</a>", "https://x.example/")).toEqual(["https://x.example/book"]);
  });

  it("explains an llms.txt that's really an HTML page", () => {
    const r = runChecks(good({ llms: { status: 200, contentType: "text/html", text: "<!doctype html>" } }), NOW);
    expect(r.find((x) => x.id === "llms")!.reason).toMatch(/HTML page/);
  });
});

describe("snapshot", () => {
  const fakeFetch = (pages: Record<string, { status?: number; body: string; type?: string }>) =>
    (async (input: string | URL | Request) => {
      const url = String(input);
      const page = pages[url];
      if (!page) return new Response("Not found", { status: 404, headers: { "content-type": "text/html" } });
      return new Response(page.body, { status: page.status ?? 200, headers: { "content-type": page.type ?? "text/html" } });
    }) as typeof fetch;

  it("fetches the homepage, robots.txt, llms.txt and a same-site Book page", async () => {
    const site = await snapshot(
      "good.example",
      fakeFetch({
        "https://good.example/": { body: GOOD_HOME },
        "https://good.example/robots.txt": { body: "User-agent: *\nAllow: /\n", type: "text/plain" },
        "https://good.example/book": { body: "janeapp.com" },
      }),
    );
    expect(site.robots?.status).toBe(200);
    expect(site.llms?.status).toBe(404);
    expect(site.bookPage).toEqual({ url: "https://good.example/book", html: "https://good.example/book\njaneapp.com" });
    expect(site.faqPage).toBeNull();
  });

  // The FAQ page is only looked for when the homepage has no FAQ schema of its own.
  const NO_FAQ_HOME = GOOD_HOME.replace(',{"@type":"FAQPage"}', "");

  it("doesn't look for an FAQ page when the homepage already has FAQ schema", async () => {
    const html = GOOD_HOME.replace("</body>", '<a href="/faq">FAQ</a></body>');
    const site = await snapshot("https://good.example/", fakeFetch({ "https://good.example/": { body: html }, "https://good.example/faq": { body: "faq" } }));
    expect(site.faqPage).toBeNull();
  });

  it("reads one copy of each page, only HTML, and a query-routed page isn't the homepage", async () => {
    const html = NO_FAQ_HOME.replace(
      "</body>",
      '<a href="/faq.pdf">FAQ</a><a href="/old-faq">FAQ</a><a href="/old-faq/">FAQ</a><a href="https://www.good.example/old-faq">FAQ</a><a href="/?page_id=42">FAQ</a></body>',
    );
    const site = await snapshot(
      "https://good.example/",
      fakeFetch({
        "https://good.example/": { body: html },
        "https://good.example/faq.pdf": { body: "%PDF-1.7", type: "application/pdf" },
        "https://good.example/old-faq": { body: "no markup" },
        "https://good.example/?page_id=42": { body: ld({ "@type": "FAQPage" }) },
      }),
    );
    // The PDF is skipped and the three /old-faq links take one try, so the third try reaches ?page_id=42.
    expect(site.faqPage?.url).toBe("https://good.example/?page_id=42");
  });

  it("reads the first same-site FAQ page that loads, skipping off-site and homepage links", async () => {
    const html = NO_FAQ_HOME.replace(
      "</body>",
      '<a href="https://other.example/faq">FAQ</a><a href="#faq">FAQ</a><a href="/faq-old">FAQ</a><a href="/faq">FAQ</a></body>',
    );
    const site = await snapshot(
      "https://good.example/",
      fakeFetch({ "https://good.example/": { body: html }, "https://good.example/faq": { body: "faq page" } }),
    );
    // /faq-old is a 404, so /faq is next; other.example and #faq are never fetched.
    expect(site.faqPage).toEqual({ url: "https://good.example/faq", html: "faq page" });
  });

  it("keeps looking past an FAQ page without markup, and names the first one if none has it", async () => {
    const marked = `<html>${ld({ "@type": "FAQPage" })}</html>`;
    const html = NO_FAQ_HOME.replace("</body>", '<a href="/blog/faq-orthotics">FAQ</a><a href="/faq">FAQ</a></body>');
    const pages = { "https://good.example/": { body: html }, "https://good.example/blog/faq-orthotics": { body: "a post" } };
    const found = await snapshot("https://good.example/", fakeFetch({ ...pages, "https://good.example/faq": { body: marked } }));
    expect(found.faqPage?.url).toBe("https://good.example/faq");
    const none = await snapshot("https://good.example/", fakeFetch({ ...pages, "https://good.example/faq": { body: "no markup" } }));
    expect(none.faqPage?.url).toBe("https://good.example/blog/faq-orthotics");
  });

  it("never takes the homepage, or a page off the site, as the FAQ page", async () => {
    const landed = (url: string, body: string) => {
      const r = new Response(body, { status: 200, headers: { "content-type": "text/html" } });
      Object.defineProperty(r, "url", { value: url });
      return r;
    };
    const homeHtml = NO_FAQ_HOME.replace(
      "</body>",
      '<a href="#faq">FAQ</a><a href="https://www.good.example/#faq">FAQ</a><a href="/faqs">FAQ</a><a href="/faq">FAQ</a></body>',
    );
    const fetchFn = (async (input: string | URL | Request) => {
      const url = String(input);
      // The site redirects / to /home, and /faqs to a help centre on another site.
      if (url === "https://good.example/" || url === "https://www.good.example/") return landed("https://good.example/home", homeHtml);
      if (url === "https://good.example/faqs") return landed("https://help.vendor.example/faq", ld({ "@type": "FAQPage" }));
      if (url === "https://good.example/faq") return landed(url, "the real FAQ");
      return new Response("", { status: 404 });
    }) as typeof fetch;
    const site = await snapshot("https://good.example/", fetchFn);
    expect(site.url).toBe("https://good.example/home");
    // #faq is /home itself, so it's dropped before fetching. www.good.example/#faq is
    // fetched but lands on /home, and /faqs lands off the site: neither counts.
    expect(site.faqPage).toEqual({ url: "https://good.example/faq", html: "the real FAQ" });
  });

  it("refuses a bot wall and an error page", async () => {
    await expect(snapshot("https://walled.example/", fakeFetch({ "https://walled.example/": { status: 403, body: "Cloudflare challenge" } }))).rejects.toThrow(
      SiteUnreachableError,
    );
    await expect(snapshot("https://gone.example/", fakeFetch({}))).rejects.toThrow(/HTTP 404/);
  });

  it("refuses a challenge page served with a 2xx status", async () => {
    const sg = '<meta http-equiv="refresh" content="0;/.well-known/sgcaptcha/?r=%2F">';
    await expect(snapshot("https://sg.example/", fakeFetch({ "https://sg.example/": { status: 202, body: sg } }))).rejects.toThrow(/bot check/);
  });

  it("scores a normal Cloudflare page that carries the Bot Fight Mode script", async () => {
    const page = GOOD_HOME.replace("</body>", '<script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script></body>');
    await expect(snapshot("https://cf.example/", fakeFetch({ "https://cf.example/": { body: page } }))).resolves.toBeDefined();
  });

  it("counts a Book link that redirects to the booking tool", async () => {
    const redirecting = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://r.example/") return new Response('<a href="/book">Book</a>', { status: 200 });
      if (url === "https://r.example/book") {
        const r = new Response("<div id=app></div>", { status: 200 });
        Object.defineProperty(r, "url", { value: "https://r.janeapp.com/" });
        return r;
      }
      return new Response("", { status: 404 });
    }) as typeof fetch;
    const site = await snapshot("https://r.example/", redirecting);
    expect(statusOf(site, "booking")).toBe("pass");
  });

  it("tries the next Book link when the first has no booking tool, matching www and http", async () => {
    const homeHtml = '<a href="/blog/when-to-book">Blog</a><a href="http://clinic.example/book">Book</a>';
    const site = await snapshot(
      "https://www.clinic.example/",
      fakeFetch({
        "https://www.clinic.example/": { body: homeHtml },
        "https://www.clinic.example/blog/when-to-book": { body: "<p>Tips</p>" },
        "http://clinic.example/book": { body: '<iframe src="https://clinic.cliniko.com/bookings"></iframe>' },
      }),
    );
    expect(site.bookPage?.url).toBe("http://clinic.example/book");
  });

  it("falls back to http when no scheme is given, and refuses a bad address", async () => {
    const httpOnly = (async (input: string | URL | Request) => {
      if (String(input).startsWith("https:")) throw new TypeError("fetch failed");
      return new Response(GOOD_HOME, { status: 200, headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    expect((await snapshot("old.example", httpOnly)).url).toBe("http://old.example/");
    await expect(snapshot("https://old.example", httpOnly)).rejects.toThrow(SiteUnreachableError);
    await expect(snapshot("clinic .ca", httpOnly)).rejects.toThrow(/isn't a website address/);
  });
});
