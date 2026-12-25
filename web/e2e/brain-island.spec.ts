import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import type { AnswerContext, Me, ProjectGraph, ReviewItem, SearchHit } from "../lib/api";
import { login, openDoc, state } from "./helpers";

// The island: from any screen, find a passage, get the part your AI needs, jump, or create; every number can be recounted from the API.
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const SIZES = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];

const island = (page: Page) => page.getByRole("dialog", { name: "Search" });
const pill = (page: Page) => page.getByRole("button", { name: "Search or ask" });
const box = (page: Page) => page.getByRole("combobox", { name: "Search query" });
const options = (page: Page) => page.getByRole("listbox", { name: "Results" }).getByRole("option");
const passages = (page: Page) => island(page).getByRole("list", { name: "Passages" }).getByRole("listitem");

async function fetchJson<T>(path: string): Promise<T> {
  const { apiUrl, tokens } = state();
  const r = await fetch(`${apiUrl}${path}`, { headers: { Authorization: `Bearer ${tokens.alice}` } });
  expect(r.ok, path).toBe(true);
  return (await r.json()) as T;
}

async function expectClean(page: Page, label: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`), `axe violations on ${label}`).toEqual([]);
}

/** Signs in and opens a doc of the sample project, ready for Ctrl+K. */
async function readDoc(page: Page): Promise<void> {
  await login(page, "alice");
  await openDoc(page, "REQ-104");
  await expect(page.locator(".doc-title")).toBeVisible();
}

async function openWithKeys(page: Page): Promise<void> {
  await page.keyboard.press("Control+k");
  await expect(box(page)).toBeFocused();
}

test("Ctrl+K opens the island on every signed-in screen, and Escape gives focus back", async ({ page }) => {
  const { projects } = state();
  await login(page, "alice");
  for (const url of ["/home", "/how-it-works", `/settings?project=${projects.sample}`, `/p/${projects.sample}?doc=REQ-104`]) {
    await page.goto(url);
    // The server sends the headings; the island is there once the page is live.
    await expect(url === "/home" ? page.getByRole("heading", { name: /Hi Alice/ }) : pill(page)).toBeVisible();
    await openWithKeys(page);
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Ask", exact: true })).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    if (url !== "/home") await expect(pill(page)).toBeFocused();
  }
  await page.evaluate(() => window.localStorage.clear());
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /Pro-Dox/ })).toBeVisible();
  await expect(pill(page)).toHaveCount(0);
});

test("the pill opens the island, and a click beside the island closes it", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await readDoc(page);
  await pill(page).click();
  await expect(box(page)).toBeFocused();
  await page.mouse.click(5, 300);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(pill(page)).toBeFocused();
});

test("Ctrl+K does not open over another dialog", async ({ page }) => {
  await page.setViewportSize(SIZES[1]);
  await readDoc(page);
  await page.getByRole("button", { name: "Open menu" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await page.keyboard.press("Control+k");
  await expect(box(page)).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(1);
});

test("a match opens its doc at the section that matched", async ({ page }) => {
  await readDoc(page);
  await openWithKeys(page);
  const answered = page.waitForResponse((r) => r.url().includes("/search?") && r.url().includes("q=charge"));
  await box(page).fill("charge");
  const [best] = ((await (await answered).json()) as { results: SearchHit[] }).results;
  await expect(options(page).first()).toHaveAttribute("data-doc", best.doc_id);
  await expect(options(page).first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL((url) => url.searchParams.get("doc") === best.doc_id && (!best.anchor || decodeURIComponent(url.hash) === `#${best.anchor}`));
});

test("asking shows the passages the API hands over, what they cost, and copies one with its source", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { projects } = state();
  await readDoc(page);
  await openWithKeys(page);
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  const question = island(page).getByRole("textbox", { name: "Ask about this repo" });
  await question.fill("charge");
  const answered = page.waitForResponse((r) => r.url().includes("/answer-context"));
  await question.press("Enter");
  const { items, used_tokens } = (await (await answered).json()) as AnswerContext;
  await expect(passages(page)).toHaveCount(items.length);
  for (const [i, item] of items.entries()) await expect(passages(page).nth(i)).toContainText(new RegExp(`^${item.n}`));

  const graph = await fetchJson<ProjectGraph>(`/api/projects/${projects.sample}/graph`);
  const saved = island(page).getByText(/tokens instead of/);
  if (graph.total_tokens > used_tokens) {
    for (const n of [used_tokens, graph.total_tokens, graph.nodes.length]) await expect(saved).toContainText(n.toLocaleString("en"));
  } else await expect(saved).toHaveCount(0);

  await passages(page).first().getByRole("button", { name: "Copy this passage" }).press("Enter");
  await expect(passages(page).first().getByRole("button", { name: "Copied" })).toBeVisible();
  // The Windows clipboard hands line breaks back as CRLF.
  const copied = (await page.evaluate(() => navigator.clipboard.readText())).replaceAll("\r\n", "\n");
  expect(copied).toBe(`${items[0].text}\n\n${items[0].cite}`.replaceAll("\r\n", "\n"));
});

test("words nobody wrote about offer to write the doc", async ({ page }) => {
  const { projects } = state();
  await readDoc(page);
  await openWithKeys(page);
  await box(page).fill("zzqqxv");
  await expect(island(page).getByText("Nothing matches. Try a shorter word.")).toBeVisible();
  await options(page).filter({ hasText: "Write a doc about “zzqqxv”" }).click();
  await expect(page).toHaveURL((url) => url.pathname === `/p/${projects.sample}` && url.searchParams.get("new") === "1" && url.searchParams.get("title") === "zzqqxv");
});

test("the counts under Look at can be recounted from the API", async ({ page }) => {
  const { projects } = state();
  const [me, graph] = await Promise.all([fetchJson<Me>("/api/me"), fetchJson<ProjectGraph>(`/api/projects/${projects.sample}/graph`)]);
  const reviews = me.projects.find((p) => p.id === projects.sample)!.role === "reviewer";
  const queue = reviews ? await fetchJson<ReviewItem[]>(`/api/projects/${projects.sample}/review-queue`) : [];
  const { nodes, edges, total_tokens } = graph;
  const waiting = new Set(queue.map((q) => q.doc_id));
  for (const n of nodes) if (n.status === "draft" || n.status === "in_review" || n.stale || n.unpublished) waiting.add(n.doc_id);
  const keys = nodes.flatMap((n) => n.text_key ?? []);
  const linked = new Set(edges.flatMap((e) => [e.source, e.target]));
  let held = 0;
  const half = nodes.map((n) => n.tokens).sort((a, b) => b - a).filter((t) => {
    const needed = held < total_tokens / 2;
    held += t;
    return needed;
  });
  const expected = Object.entries({
    "Needs you": waiting.size,
    "Same text": keys.filter((k) => keys.indexOf(k) !== keys.lastIndexOf(k)).length,
    Biggest: half.length,
    "Nearly empty": nodes.filter((n) => n.tokens < 50).length,
    "No links found": nodes.filter((n) => !linked.has(n.doc_id)).length,
  }).flatMap(([name, n]) => (n > 0 ? [`${name} ${n.toLocaleString("en")}`] : []));

  await readDoc(page);
  await openWithKeys(page);
  const lenses = options(page).filter({ hasText: /^(Needs you|Same text|Biggest|Nearly empty|No links found)/ });
  await expect(lenses).toHaveText(expected);
  await lenses.filter({ hasText: "Biggest" }).click();
  await expect(page).toHaveURL((url) => url.pathname === `/p/${projects.sample}` && url.searchParams.get("lens") === "biggest");
});

test("outside a project, matches say where they are from and a question goes to the project a person picks", async ({ page }) => {
  const { projects } = state();
  await login(page, "alice");
  await page.goto("/how-it-works");
  await expect(pill(page)).toBeVisible();
  await openWithKeys(page);
  await expect(options(page).filter({ hasText: /^Home$/ })).toBeVisible();
  await box(page).fill("charge");
  const match = options(page).and(page.locator("[data-doc]")).first();
  const names = (await fetchJson<Me>("/api/me")).projects.map((p) => p.name);
  await expect(match).toBeVisible();
  const text = await match.innerText();
  expect(names.some((n) => text.includes(n))).toBe(true);

  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(island(page).getByRole("textbox", { name: "Ask about this repo" })).toHaveValue("charge");
  const picker = island(page).getByRole("combobox", { name: "Project to ask" });
  const other = (await fetchJson<Me>("/api/me")).projects.find((p) => p.id !== projects.sample)!;
  await picker.selectOption(other.id === (await picker.inputValue()) ? projects.sample : other.id);
  const asked = await picker.inputValue();
  await page.waitForResponse((r) => r.url().includes(`/projects/${asked}/answer-context`));
});

for (const scheme of ["light", "dark"] as const) {
  for (const size of SIZES) {
    test(`the island is accessible, ${scheme} ${size.width}`, async ({ page }, info) => {
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme: scheme });
      await readDoc(page);
      await expectClean(page, "closed");
      await openWithKeys(page);
      await expect(options(page).filter({ hasText: /^Biggest/ })).toBeVisible();
      await expectClean(page, "where to go");
      await page.screenshot({ path: info.outputPath("empty.png") });
      await box(page).fill("charge");
      await expect(options(page).and(page.locator("[data-doc]")).first()).toBeVisible();
      await expectClean(page, "matches");
      await page.screenshot({ path: info.outputPath("matches.png") });
      await page.getByRole("button", { name: "Ask", exact: true }).click();
      await expect(passages(page).first()).toBeVisible();
      await expectClean(page, "passages");
      await page.screenshot({ path: info.outputPath("passages.png") });
    });
  }
}
