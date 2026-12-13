import { describe, expect, it } from "vitest";
import { blocksCrawler, findBookLink, jsonLdTypes, runChecks, score, type SiteSnapshot } from "../src/checker/checks.js";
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
  });

  it("needs a booking tool on the homepage or the Book page; a contact form doesn't count", () => {
    expect(statusOf(good({ bookPage: { url: "https://good.example/book", html: "<form>Request an appointment</form>" } }), "booking")).toBe("fail");
    expect(statusOf(good({ bookPage: null }), "booking")).toBe("fail");
    const onHome = good({ ...home(GOOD_HOME.replace("</body>", '<a href="https://good.cliniko.com/bookings">x</a></body>')), bookPage: null });
    expect(statusOf(onHome, "booking")).toBe("pass");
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

describe("findBookLink", () => {
  it("finds a Book or Appointment link and resolves it", () => {
    expect(findBookLink('<a href="/about">About</a><a href="/visit"><span>Book an appointment</span></a>', "https://x.example/")).toBe(
      "https://x.example/visit",
    );
    expect(findBookLink('<a href="mailto:a@b.c">Book by email</a>', "https://x.example/")).toBeNull();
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
    expect(site.bookPage).toEqual({ url: "https://good.example/book", html: "janeapp.com" });
  });

  it("refuses a bot wall and an error page", async () => {
    await expect(snapshot("https://walled.example/", fakeFetch({ "https://walled.example/": { status: 403, body: "Cloudflare challenge" } }))).rejects.toThrow(
      SiteUnreachableError,
    );
    await expect(snapshot("https://gone.example/", fakeFetch({}))).rejects.toThrow(/HTTP 404/);
  });
});
