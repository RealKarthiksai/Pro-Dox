import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { login, state } from "./helpers";

// The home page: a search lights exactly the docs it found, the map has a text twin, and every repo tile opens its project.
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const SIZES = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];

const search = (page: Page) => page.getByRole("searchbox", { name: "Search all documents" });
const map = (page: Page) => page.getByRole("img", { name: /^Map of \d+ docs in \d+ projects$/ });

async function expectClean(page: Page, label: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const report = violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
  expect(report, `axe violations on ${label}`).toEqual([]);
}

/** Tabs until the focused element satisfies `match`; fails after `max` stops. */
async function tabTo(page: Page, match: (el: Element) => boolean, max = 40): Promise<void> {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    if (await page.evaluate(`(${match.toString()})(document.activeElement)`)) return;
  }
  throw new Error("Tab never got there");
}

test("the docs a search finds are the lit docs, in the list and on the map", async ({ page }) => {
  await login(page, "alice");
  await expect(map(page)).toBeVisible();
  await search(page).fill("charge");
  const results = page.getByRole("list", { name: "Search results" }).getByRole("link");
  await expect(results.first()).toBeVisible();
  const found = await results.evaluateAll((els) => [...new Set(els.map((e) => e.getAttribute("data-doc-id")))].sort());

  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await tabTo(page, (el) => el.textContent === "Show as list");
  await page.keyboard.press("Enter");
  const list = page.getByRole("list", { name: "All docs by project" });
  const lit = list.locator("a[data-lit]");
  await expect(lit.first()).toContainText(/matches \[\d+\]$/);
  expect(await lit.evaluateAll((els) => els.map((e) => e.getAttribute("data-doc-id")).sort())).toEqual(found);

  await search(page).fill("");
  await expect(lit).toHaveCount(0);
});

test("asking shows numbered passages and what they cost next to the whole project", async ({ page, request }) => {
  const { apiUrl, tokens } = state();
  await login(page, "alice");
  await expect(map(page)).toBeVisible();
  await search(page).fill("charge");
  const answered = page.waitForResponse((r) => r.url().includes("/answer-context"));
  await search(page).press("Enter");
  const response = await answered;
  const { used_tokens, items } = (await response.json()) as { used_tokens: number; items: unknown[] };
  await expect(page.getByRole("list", { name: "Passages" }).getByRole("listitem")).toHaveCount(items.length);

  const pid = /projects\/([^/]+)\/answer-context/.exec(response.url())![1];
  const graph = (await (await request.get(`${apiUrl}/api/projects/${pid}/graph`, { headers: { Authorization: `Bearer ${tokens.alice}` } })).json()) as { total_tokens: number };
  const saved = page.getByText(/tokens instead of/);
  if (graph.total_tokens > used_tokens) {
    await expect(saved).toContainText(used_tokens.toLocaleString("en"));
    await expect(saved).toContainText(graph.total_tokens.toLocaleString("en"));
  } else await expect(saved).toHaveCount(0);
});

test("a project tile is within 40 Tabs and its page opens", async ({ page }) => {
  const { projects } = state();
  await login(page, "alice");
  await page.evaluate((href) => { (window as unknown as { wanted: string }).wanted = href; }, `/p/${projects.sample}`);
  await tabTo(page, (el) => el.getAttribute("href") === (window as unknown as { wanted: string }).wanted && el.closest('[aria-label="Repos"]') !== null);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/p/${projects.sample}`));
});

test("a repo opened from its tile shows its header", async ({ page }) => {
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in with GitHub" }).click();
  await page.getByLabel("GitHub token").fill("test-token");
  await page.getByRole("button", { name: "Connect GitHub" }).click();
  await page.getByRole("button", { name: "Open octo/hello-docs" }).click();
  await expect(page.getByRole("heading", { name: "octo/hello-docs", level: 1 })).toBeVisible({ timeout: 100_000 });
});

for (const scheme of ["light", "dark"] as const) {
  for (const size of SIZES) {
    test(`home is accessible, ${scheme} ${size.width}`, async ({ page }, info) => {
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme: scheme });
      await login(page, "alice");
      await expect(map(page)).toBeVisible();
      await expectClean(page, "home, idle");
      await page.screenshot({ path: info.outputPath("idle.png") });
      await page.getByRole("button", { name: "Show as list" }).click();
      await expect(page.getByRole("list", { name: "All docs by project" })).toBeVisible();
      await expectClean(page, "home, list");
      await page.getByRole("button", { name: "Show as map" }).click();
      await search(page).fill("charge");
      await expect(page.getByRole("list", { name: "Search results" })).toBeVisible();
      await search(page).press("Enter");
      await expect(page.getByRole("list", { name: "Passages" })).toBeVisible();
      await expectClean(page, "home, answered");
      await page.screenshot({ path: info.outputPath("answered.png") });
    });
  }
}
