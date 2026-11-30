// Usage: node e2e/lighthouse.mjs <cdpPort> <url>...
// Prints one JSON line per URL: {url, performance, accessibility, failing}.
import lighthouse from "lighthouse";
import desktopConfig from "lighthouse/core/config/desktop-config.js";

const [port, ...urls] = process.argv.slice(2);
if (!port || urls.length === 0) {
  console.error("usage: node e2e/lighthouse.mjs <cdpPort> <url>...");
  process.exit(2);
}

const lines = [];
for (const url of urls) {
  const rr = await lighthouse(
    url,
    { port: Number(port), output: "json", logLevel: "error", onlyCategories: ["performance", "accessibility"], disableStorageReset: true },
    desktopConfig,
  );
  const { categories, audits } = rr.lhr;
  const failing = categories.accessibility.auditRefs
    .filter((ref) => ref.weight > 0 && audits[ref.id].score !== null && audits[ref.id].score < 1)
    .map((ref) => ref.id);
  lines.push(JSON.stringify({ url, performance: categories.performance.score, accessibility: categories.accessibility.score, failing }));
}

// Lighthouse leaves its CDP socket open, so exit explicitly once stdout has flushed.
process.stdout.write(`${lines.join("\n")}\n`, () => process.exit(0));
