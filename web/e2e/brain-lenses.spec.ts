import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import type { GraphNode, Me, Project, ProjectGraph, ReviewItem } from "../lib/api";
import { login, state } from "./helpers";

// The lenses on the home map: every count can be recounted from the API, each lens has a next step, and identical texts show once.
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const CORS = { "access-control-allow-origin": "*" };

const bar = (page: Page) => page.getByRole("group", { name: "What to look at" });
const lens = (page: Page, name: string) => bar(page).getByRole("button", { name: new RegExp(`^${name} [\\d,]+$`) });
const search = (page: Page) => page.getByRole("searchbox", { name: "Search all documents" });
const map = (page: Page) => page.getByRole("img", { name: /^Map of / });

async function fetchJson<T>(path: string): Promise<T> {
  const { apiUrl, tokens } = state();
  const r = await fetch(`${apiUrl}${path}`, { headers: { Authorization: `Bearer ${tokens.alice}` } });
  expect(r.ok, path).toBe(true);
  return (await r.json()) as T;
}

/** The counts on the buttons, by name. */
async function shownCounts(page: Page): Promise<Record<string, number>> {
  const names = await bar(page).getByRole("button").allInnerTexts();
  return Object.fromEntries(names.map((text) => {
    const [, name, count] = /^(.*?)\s+([\d,]+)$/.exec(text.trim())!;
    return [name, Number(count.replaceAll(",", ""))];
  }));
}

/** The same counts, worked out from the API's answers alone. */
function recount(graphs: ProjectGraph[], queues: Map<string, ReviewItem[]>): Record<string, number> {
  const nodes = graphs.flatMap((g) => g.nodes.map((n) => ({ ...n, pid: g.project_id })));
  const waiting = new Set([...queues].flatMap(([pid, items]) => items.map((i) => `${pid}/${i.doc_id}`)));
  for (const n of nodes) if (n.status === "draft" || n.status === "in_review" || n.stale || n.unpublished) waiting.add(`${n.pid}/${n.doc_id}`);
  const keys = nodes.flatMap((n) => (n.text_key ? [n.text_key] : []));
  const linked = new Set(graphs.flatMap((g) => g.edges.flatMap((e) => [`${g.project_id}/${e.source}`, `${g.project_id}/${e.target}`])));
  const total = nodes.reduce((sum, n) => sum + n.tokens, 0);
  let held = 0;
  const half = nodes.map((n) => n.tokens).sort((a, b) => b - a).filter((t) => {
    const needed = held < total / 2;
    held += t;
    return needed;
  });
  const few = graphs.filter((g) => g.nodes.length < 3).length;
  const all = {
    "Needs you": waiting.size,
    "Same text": keys.filter((k) => keys.indexOf(k) !== keys.lastIndexOf(k)).length,
    Biggest: total > 0 ? half.length : 0,
    "Nearly empty": nodes.filter((n) => n.tokens < 50).length,
    "No links found": nodes.filter((n) => !linked.has(`${n.pid}/${n.doc_id}`)).length,
    "Just started": few >= 2 && graphs.length - few >= 2 ? few : 0,
  };
  return Object.fromEntries(Object.entries(all).filter(([, n]) => n > 0));
}

interface Fake { name: string; docs: Partial<GraphNode>[] }

const node = (n: Partial<GraphNode>, i: number): GraphNode =>
  ({ doc_id: `D-${i}`, title: `Doc ${i}`, path: `docs/${i}.md`, type: "guide", status: "approved", stale: false, tokens: 400 + i * 10, text_key: null, unpublished: false, ...n });

/** Replaces the account's projects with fixed ones, so that rules which need many docs can be checked. */
async function withProjects(page: Page, fakes: Fake[]): Promise<Project[]> {
  const me = await fetchJson<Me>("/api/me");
  const projects = fakes.map((f, i): Project => ({ ...me.projects[0], id: `prj_fake${i}`, name: f.name, github_repo: null, can: { propose: true } }));
  await page.route("**/api/me", (route) => route.fulfill({ json: { ...me, projects }, headers: CORS }));
  await page.route("**/api/projects/prj_fake*/**", (route) => route.fulfill({ json: [], headers: CORS }));
  await page.route("**/agent-connections", (route) => route.fulfill({ json: { can_manage: false, uv_found: true, connections: [] }, headers: CORS }));
  await page.route("**/graph*", (route) => {
    const i = Number(/prj_fake(\d+)\/graph/.exec(route.request().url())![1]);
    const nodes = fakes[i].docs.map(node);
    const graph: ProjectGraph = { project_id: projects[i].id, branch: "main", nodes, edges: [], total_tokens: nodes.reduce((s, n) => s + n.tokens, 0) };
    return route.fulfill({ json: graph, headers: CORS });
  });
  return projects;
}

const many = (count: number, of: (i: number) => Partial<GraphNode> = () => ({})) => Array.from({ length: count }, (_, i) => of(i));

const FAKES: Fake[] = [
  { name: "atlas", docs: many(9, (i) => ({ text_key: i < 3 ? `same-${i}` : null })) },
  { name: "atlas-backup", docs: many(5, (i) => ({ text_key: i < 3 ? `same-${i}` : null })) },
  { name: "notes", docs: many(4, (i) => ({ tokens: i === 0 ? 900 : 12 })) },
  { name: "seed", docs: many(1) },
  { name: "Menu", docs: [] },
];

async function expectClean(page: Page, label: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`), label).toEqual([]);
}

test("every lens count can be recounted from the API", async ({ page }) => {
  const me = await fetchJson<Me>("/api/me");
  const graphs = await Promise.all(me.projects.map((p) => fetchJson<ProjectGraph>(`/api/projects/${p.id}/graph`)));
  const queues = new Map<string, ReviewItem[]>();
  for (const p of me.projects.filter((x) => x.role === "reviewer")) queues.set(p.id, await fetchJson<ReviewItem[]>(`/api/projects/${p.id}/review-queue`));
  await login(page, "alice");
  await expect(bar(page)).toBeVisible();
  expect(await shownCounts(page)).toEqual(recount(graphs, queues));
});

test("no links found lists docs without links and copies a link, by keyboard alone; typing clears the lens", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await withProjects(page, FAKES);
  await login(page, "alice");
  const button = lens(page, "No links found");
  await expect(button).toBeVisible();
  await expect(bar(page).locator('[aria-pressed="true"]')).toHaveCount(0);
  for (let i = 0; i < 30 && !(await button.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(button).toHaveAttribute("aria-pressed", "true");
  const list = page.getByRole("list", { name: "No links found" });
  await expect(list.getByRole("listitem")).toHaveCount(12);
  await page.getByRole("button", { name: "Show all 19" }).press("Enter");
  await expect(list.getByRole("listitem")).toHaveCount(19);
  await list.getByRole("button", { name: "Copy a link to paste: Doc 0" }).first().press("Enter");
  await expect(page.getByText(/^Link copied/)).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("[Doc 0](/docs/0.md)");

  await search(page).fill("x");
  await expect(button).toHaveAttribute("aria-pressed", "false");
  await expect(list).toHaveCount(0);
  await button.press("Enter");
  await expect(search(page)).toHaveValue("");
});

test("identical texts collapse into one result with one number", async ({ page }) => {
  const [atlas, backup] = await withProjects(page, FAKES);
  const hit = (docId: string, score: number) => ({ doc_id: docId, title: "Doc 1", heading: "", snippet: "The same words", path: "docs/1.md", status: "approved", trust: "approved", stale: false, score, flags: [] });
  await page.route("**/search?*", (route) =>
    route.fulfill({ json: { results: [atlas, backup].some((p) => route.request().url().includes(`${p.id}/`)) ? [hit("D-1", 1)] : [] }, headers: CORS }));
  await login(page, "alice");
  await expect(map(page)).toBeVisible();
  await search(page).fill("words");
  const results = page.getByRole("list", { name: "Search results" });
  await expect(results.getByRole("listitem")).toHaveCount(1);
  await expect(results.getByRole("link", { name: "Also in atlas-backup" })).toHaveAttribute("href", `/p/${backup.id}?doc=D-1`);
  await expect(page.getByText("1 match in 2 projects")).toBeVisible();
  await page.getByRole("button", { name: "Show as list" }).click();
  await expect(page.locator("a[data-lit]")).toHaveText(["Doc 1 matches [1]", "Doc 1 matches [1]"]);

  await lens(page, "Same text").click();
  await page.getByText("3 docs in atlas-backup match docs in atlas").click();
  await expect(page.getByRole("link", { name: "atlas-backup docs/1.md" })).toBeVisible();
});

test("a search without a match offers to write the doc", async ({ page }) => {
  const [atlas] = await withProjects(page, FAKES);
  await page.route("**/search?*", (route) => route.fulfill({ json: { results: [] }, headers: CORS }));
  await login(page, "alice");
  await search(page).fill("billing rules");
  await expect(page.getByRole("link", { name: "Write a doc about this" })).toHaveAttribute("href", `/p/${atlas.id}?new=1&title=billing+rules`);
});

test("a passage and its dot point at each other", async ({ page }) => {
  await login(page, "alice");
  await expect(map(page)).toBeVisible();
  await search(page).fill("charge");
  await search(page).press("Enter");
  const passages = page.getByRole("list", { name: "Passages" }).getByRole("listitem");
  await expect(passages.nth(1)).toBeVisible();
  const link = passages.nth(1).getByRole("link");
  const docId = new URL((await link.getAttribute("href"))!, "http://x").searchParams.get("doc")!;
  const pixels = () => map(page).evaluate((el) => (el as HTMLCanvasElement).toDataURL());
  await page.mouse.move(2, 2);
  const before = await pixels();
  await link.focus();
  await expect(page.locator(`div[data-pointed="${docId}"]`)).toBeVisible();
  await expect.poll(pixels).not.toBe(before);
  await link.blur();
  await expect(page.locator("div[data-pointed]")).toHaveCount(0);

  // Finds the lit dot by looking for its tooltip, the way a pointer would.
  const canvas = map(page);
  await canvas.scrollIntoViewIfNeeded();
  const box = (await canvas.boundingBox())!;
  const spot = await canvas.evaluate((el) => {
    const c = el as HTMLCanvasElement;
    const { data, width } = c.getContext("2d")!.getImageData(0, 0, c.width, c.height);
    const scale = c.width / c.clientWidth;
    const lit: { x: number; y: number }[] = [];
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] === 0xff && data[i + 1] === 0xc8 && data[i + 2] === 0x3d) lit.push({ x: ((i / 4) % width) / scale, y: Math.floor(i / 4 / width) / scale });
    }
    return lit[Math.floor(lit.length / 2)];
  });
  await page.mouse.move(box.x + spot.x, box.y + spot.y);
  await expect(page.getByText(/^Go to \[\d+\]$/)).toBeVisible();
  const wanted = await page.locator("div[data-pointed]").getAttribute("data-pointed");
  await expect(page.locator("li[data-pointed]").first()).toBeVisible();
  await page.mouse.click(box.x + spot.x, box.y + spot.y);
  await expect.poll(() => page.evaluate(() => new URL((document.activeElement as HTMLAnchorElement).href ?? "http://x").searchParams.get("doc"))).toBe(wanted);
  await expect(page).toHaveURL(/\/home$/);
});

test("projects with two docs or fewer are one lobe, one lens and one group in the list", async ({ page }) => {
  const projects = await withProjects(page, FAKES);
  await login(page, "alice");
  await expect(page.getByRole("img", { name: "Map of 19 docs in 5 projects" })).toBeVisible();
  await lens(page, "Just started").click();
  await expect(page.getByText("2 projects hold two docs or fewer.").last()).toBeVisible();
  await expect(page.getByRole("link", { name: "Write the first doc: Menu" })).toHaveAttribute("href", `/p/${projects[4].id}?new=1`);
  await expect(page.getByRole("link", { name: "See Menu" })).toHaveAttribute("href", `/p/${projects[4].id}`);
  await expect(page.getByRole("list", { name: "Repos" }).getByText("No docs yet. Write the first one.")).toBeVisible();
  await expect(page.getByRole("list", { name: "Repos" }).getByText("3 of 5 docs have the same text as atlas")).toBeVisible();
  await page.getByRole("button", { name: "Show as list" }).click();
  const list = page.getByRole("list", { name: "All docs by project" });
  await expect(list.getByRole("link", { name: "seed", exact: true })).toBeVisible();
  await expect(list.getByText("Just started", { exact: true })).toBeVisible();
  expect(Object.keys(JSON.parse((await page.evaluate(() => localStorage.getItem("prodox.hues")))!) as object).sort()).toEqual(projects.map((p) => p.id).sort());
});

test("with fewer than two small projects nothing is grouped", async ({ page }) => {
  await withProjects(page, FAKES.slice(0, 4));
  await login(page, "alice");
  await expect(map(page)).toBeVisible();
  await expect(lens(page, "Nearly empty")).toBeVisible();
  await expect(lens(page, "Just started")).toHaveCount(0);
});

for (const scheme of ["light", "dark"] as const) {
  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    test(`every lens is accessible, ${scheme} ${size.width}`, async ({ page }, info) => {
      test.setTimeout(120_000);
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme: scheme });
      await withProjects(page, [...FAKES, { name: "drafts", docs: many(3, (i) => (i === 0 ? { status: "draft" } : i === 1 ? { unpublished: true } : { stale: true })) }]);
      await login(page, "alice");
      await expect(bar(page)).toBeVisible();
      const names = Object.keys(await shownCounts(page));
      expect(names).toEqual(["Needs you", "Same text", "Biggest", "Nearly empty", "No links found", "Just started"]);
      for (const name of names) {
        await lens(page, name).click();
        for (const group of await page.locator("details").all()) await group.evaluate((el) => { (el as HTMLDetailsElement).open = true; });
        await expectClean(page, name);
        await page.screenshot({ path: info.outputPath(`${name}.png`) });
      }
    });
  }
}
