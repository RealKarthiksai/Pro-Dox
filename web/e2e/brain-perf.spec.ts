import { expect, test } from "@playwright/test";
import { login } from "./helpers";

// The map stays cheap with 600 docs and does nothing at all once the pointer has left.
const DOCS = 600;
const P95_MS = 6;

test("the map draws 600 docs fast and stops when nothing changes", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => {
    const times: number[] = [];
    (window as unknown as { drawTimes: number[] }).drawTimes = times;
    new PerformanceObserver((list) => { for (const e of list.getEntriesByName("brain-draw")) times.push(e.duration); }).observe({ entryTypes: ["measure"] });
  });
  await page.route("**/graph*", async (route) => {
    const pid = /projects\/([^/]+)\/graph/.exec(route.request().url())![1];
    const nodes = Array.from({ length: DOCS }, (_, i) => ({
      doc_id: `T-${i}`, title: `Test doc ${i}`, path: `docs/${String(i).padStart(4, "0")}.md`, type: "guide", status: "approved", stale: false, tokens: 50 + ((i * 7919) % 4000),
    }));
    const edges = nodes.slice(1).map((n, i) => ({ source: n.doc_id, target: nodes[(i * 31) % DOCS].doc_id, kind: "links" })).filter((e) => e.source !== e.target);
    await route.fulfill({ json: { project_id: pid, branch: "main", nodes, edges, total_tokens: nodes.reduce((s, n) => s + n.tokens, 0) }, headers: { "access-control-allow-origin": "*" } });
  });
  await login(page, "alice");
  const canvas = page.getByRole("img", { name: /^Map of / });
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  for (let i = 0; i <= 120; i++) {
    await page.mouse.move(box.x + (box.width * i) / 120, box.y + box.height * (0.35 + 0.15 * Math.sin(i / 6)));
  }
  await page.mouse.move(2, 2);
  const times = () => page.evaluate(() => (window as unknown as { drawTimes: number[] }).drawTimes);
  await page.waitForTimeout(1000);
  const drawn = (await times()).slice();
  expect(drawn.length).toBeGreaterThan(20);
  const p95 = [...drawn].sort((a, b) => a - b)[Math.floor(drawn.length * 0.95)];
  console.log(`brain-draw: ${drawn.length} frames, p95 ${p95.toFixed(2)} ms`);
  expect(p95).toBeLessThanOrEqual(P95_MS);

  await page.waitForTimeout(1000);
  expect((await times()).length, "frames drawn while idle").toBe(drawn.length);
});
