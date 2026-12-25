import { chromium, expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { state } from "./helpers";

// T1-06: Lighthouse desktop performance >= 95 and accessibility 100 on the production build.
const CDP_PORT = process.env.E2E_CDP_PORT ?? "9339";
// Async on purpose: Playwright must keep servicing the browser while Lighthouse drives it.
const run = promisify(execFile);

interface Scores {
  url: string;
  performance: number;
  accessibility: number;
  failing: string[];
}

test("reader scores Lighthouse performance >= 95 and accessibility 100", async () => {
  test.setTimeout(180_000);
  const { tokens, projects, webUrl } = state();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "prodox-lh-"));
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    args: [`--remote-debugging-port=${CDP_PORT}`],
  });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(webUrl);
    await page.evaluate((t) => window.localStorage.setItem("prodox.token", t), tokens.alice);

    const urls = [`${webUrl}/`, `${webUrl}/home`, `${webUrl}/p/${projects.sample}?doc=REQ-104`, `${webUrl}/p/${projects.sample}/review`];
    const { stdout: out } = await run(process.execPath, ["e2e/lighthouse.mjs", CDP_PORT, ...urls], { encoding: "utf8", timeout: 150_000 });
    console.log(out);
    const results = out.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as Scores);
    expect(results).toHaveLength(urls.length);
    for (const r of results) {
      expect(r.performance, `performance of ${r.url}`).toBeGreaterThanOrEqual(0.95);
      expect(r.accessibility, `accessibility of ${r.url} (failing: ${r.failing.join(", ")})`).toBe(1);
    }
  } finally {
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
