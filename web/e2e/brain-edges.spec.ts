import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { EXAMPLES, SAMPLE_DOCS } from "../lib/example";
import type { AnswerContext, FormatCard, Project, ProjectGraph, SearchHit } from "../lib/api";
import { login, state } from "./helpers";

// The edge screens: the welcome example quotes real files, How it works counts equal the API's, Connect and Settings tell the truth, 404 has a way out.
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const SAMPLE_REPO = path.resolve(__dirname, "../../examples/sample-repo");
const SHOTS = path.resolve(__dirname, "../test-results/edges");

async function fetchJson<T>(p: string): Promise<T> {
  const { apiUrl, tokens } = state();
  const r = await fetch(`${apiUrl}${p}`, { headers: { Authorization: `Bearer ${tokens.alice}` } });
  expect(r.ok, p).toBe(true);
  return (await r.json()) as T;
}

test("every quote in the example is in its sample-repo file", () => {
  expect(SAMPLE_DOCS).toHaveLength(7);
  for (const e of EXAMPLES) {
    const doc = SAMPLE_DOCS.find((d) => d.id === e.docId);
    expect(doc, e.docId).toBeDefined();
    const text = fs.readFileSync(path.join(SAMPLE_REPO, doc!.path), "utf8");
    expect(text, `${e.docId} still says: ${e.quote}`).toContain(e.quote);
  }
});

test("the welcome example works from the keyboard and is tagged", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();
  await expect(page.getByRole("heading", { name: /Pro-Dox/ })).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "Example" })).toBeVisible();
  await expect(page.getByText("From the demo project that comes with Pro-Dox.")).toBeVisible();
  await expect(page.getByText(EXAMPLES[0].quote)).toBeVisible();

  const second = page.getByRole("button", { name: EXAMPLES[1].question });
  await page.getByRole("button", { name: EXAMPLES[0].question }).focus();
  await page.keyboard.press("Tab");
  await expect(second).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(second).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText(EXAMPLES[1].quote)).toBeVisible();
  await expect(page.getByText("docs/adr/ADR-001-idempotent-charges.md")).toBeVisible();
});

test("How it works: the four bands are the API's counts", async ({ page }) => {
  await login(page, "alice");
  const sample = state().projects.sample;
  await page.goto("/how-it-works");
  await page.getByLabel("Repo to search").selectOption(sample);
  await page.getByLabel("Your question").fill("charge");
  await page.getByRole("button", { name: "Try it" }).click();
  const bands = page.getByRole("list", { name: "What happened to your question" }).getByRole("listitem");
  await expect(bands).toHaveCount(4);

  const { results } = await fetchJson<{ results: SearchHit[] }>(`/api/projects/${sample}/search?q=charge&k=8&explain=true`);
  const pack = await fetchJson<AnswerContext>(`/api/projects/${sample}/answer-context?q=charge&k=6`);
  const expected = [
    results.filter((h) => h.why?.keyword_rank != null).length,
    results.filter((h) => h.why?.meaning_rank != null).length,
    results.length,
    pack.items.length,
  ];
  for (const [i, count] of expected.entries()) await expect(bands.nth(i).locator("p").first()).toHaveText(String(count));
  await expect(bands.nth(3)).toContainText(`About ${pack.used_tokens.toLocaleString()} tokens`);
  await expect(page.getByLabel("Why each result matched").getByRole("listitem")).toHaveCount(results.length);
});

test("Connect: says what the key may do, matching the project's approval setting", async ({ page }) => {
  await login(page, "alice");
  const sample = state().projects.sample;
  const project = await fetchJson<Project>(`/api/projects/${sample}`);
  await page.goto(`/p/${sample}/connect`);
  const block = page.getByRole("region", { name: "What it may do" });
  await expect(block).toContainText(project.require_human_approval ? "They wait for a person to approve them." : "They go live straight away.");
  await expect(block.getByRole("link", { name: "Settings" })).toHaveAttribute("href", `/settings?project=${sample}`);
  await page.getByRole("radio", { name: /Cursor/ }).click();
  await page.getByRole("button", { name: "Create connection key" }).click();
  await expect(page.locator("pre", { hasText: "mcpServers" })).toBeVisible();
  const row = page.getByRole("listitem").filter({ hasText: "Cursor" }).filter({ hasText: "Not used yet" });
  await expect(row).toHaveCount(1);
  await row.getByRole("button", { name: "Disconnect" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Disconnect" }).click();
  await expect(row).toHaveCount(0);
});

test("Settings: each format shows its file beside how it reads, with real counts", async ({ page }) => {
  await login(page, "alice");
  const sample = state().projects.sample;
  const formats = await fetchJson<FormatCard[]>("/api/formats");
  const graph = await fetchJson<ProjectGraph>(`/api/projects/${sample}/graph`);
  await page.goto(`/settings?project=${sample}`);
  const list = page.getByRole("list", { name: "Document formats" });
  await expect(list.getByRole("listitem")).toHaveCount(formats.length);
  for (const f of formats) {
    const card = list.getByRole("listitem").filter({ has: page.getByRole("heading", { name: f.name, exact: true }) });
    await expect(card.getByText("How to change: Open a doc, choose Format options.")).toBeVisible();
    const n = graph.nodes.filter((node) => node.type === f.key).length;
    if (n > 0) await expect(card.getByRole("link", { name: `${n} ${n === 1 ? "doc" : "docs"} here` })).toBeVisible();
    else await expect(card.getByRole("link", { name: /docs? here$/ })).toHaveCount(0);
  }
  await expect(page.getByRole("link", { name: "Back to the repo" })).toBeVisible();
});

test("404 offers search and home", async ({ page }) => {
  await login(page, "alice");
  await page.goto("/no-such-page");
  await expect(page.getByRole("heading", { name: "This page isn't here" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Go home" })).toBeVisible();
  await page.getByRole("button", { name: "Search your docs" }).click();
  await expect(page.getByRole("dialog", { name: "Search" })).toBeVisible();
});

async function axeClean(page: Page, label: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`), `axe on ${label}`).toEqual([]);
}

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  for (const scheme of ["light", "dark"] as const) {
    test(`edge screens are axe clean and photographed at ${width}, ${scheme}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme });
      fs.mkdirSync(SHOTS, { recursive: true });
      const sample = state().projects.sample;
      const shot = (name: string) => page.screenshot({ path: path.join(SHOTS, `${name}-${width}-${scheme}.png`), fullPage: true });

      await page.goto("/");
      await page.evaluate(() => window.localStorage.clear());
      await page.reload();
      await axeClean(page, "welcome");
      await shot("welcome");
      await page.goto("/how-it-works");
      await axeClean(page, "how it works, signed out");

      await login(page, "alice");
      await page.goto("/how-it-works");
      await page.getByLabel("Repo to search").selectOption(sample);
      await page.getByLabel("Your question").fill("charge");
      await page.getByRole("button", { name: "Try it" }).click();
      await expect(page.getByRole("list", { name: "What happened to your question" })).toBeVisible();
      await axeClean(page, "how it works, after a run");
      await shot("how");
      for (const [name, url] of [["connect", `/p/${sample}/connect`], ["settings", `/settings?project=${sample}`], ["404", "/no-such-page"]] as const) {
        await page.goto(url);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await axeClean(page, name);
        await shot(name);
      }
    });
  }
}
