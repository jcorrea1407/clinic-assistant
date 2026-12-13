import { runChecks, score } from "../src/checker/checks.js";
import { SiteUnreachableError, snapshot } from "../src/checker/fetch.js";

// Scores a website's agent-readiness with the niche scan's checks (portfolio #84).
// It also opens each pitch video.
//
//   npm run check-site -- https://example.com          a readable report
//   npm run check-site -- https://example.com --json   the same, as JSON

const args = process.argv.slice(2);
const json = args.includes("--json");
const url = args.find((a) => !a.startsWith("--"));
if (!url) {
  console.error("Usage: npm run check-site -- <url> [--json]");
  process.exit(1);
}

try {
  const site = await snapshot(url);
  const results = runChecks(site);
  const { passed, scored } = score(results);
  if (json) {
    console.log(JSON.stringify({ url: site.url, checkedAt: new Date().toISOString(), score: { passed, scored }, results }, null, 2));
  } else {
    console.log(`${site.url}\nScore: ${passed}/${scored}\n`);
    const mark = { pass: "✓", fail: "✗", unknown: "?" } as const;
    for (const r of results) console.log(`${mark[r.status]} ${r.name.padEnd(22)} ${r.reason}`);
    if (scored < results.length) console.log(`\n? = couldn't tell from the HTML, so left out of the score.`);
  }
} catch (error) {
  if (error instanceof SiteUnreachableError) {
    console.error(error.message);
    process.exit(2);
  }
  throw error;
}
