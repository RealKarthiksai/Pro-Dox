import { expect, test } from "@playwright/test";
import type { DocDetail, Proposal } from "../lib/api";
import { countChanges, lineDiff } from "../lib/diff";
import { login, openDoc, sentProposal, state } from "./helpers";

// Reader, editor, new doc and review: copy a section, check a change before saving, see an existing doc, and read a change's true size.
const DOC = "REQ-105";

async function fetchJson<T>(path: string): Promise<T> {
  const { apiUrl, tokens, projects } = state();
  const r = await fetch(`${apiUrl}/api/projects/${projects.sample}${path}`, { headers: { Authorization: `Bearer ${tokens.rita}` } });
  expect(r.ok, path).toBe(true);
  return (await r.json()) as T;
}

test("a copied section is the doc's own text with its citation", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await login(page, "dave");
  await openDoc(page, DOC);
  await expect(page.locator(".doc-title")).toBeVisible();
  await page.locator("summary", { hasText: "Sections" }).click();
  await page.getByRole("button", { name: "Copy this section for my agent" }).click();
  const copied = (await page.evaluate(() => navigator.clipboard.readText())).replaceAll("\r\n", "\n");
  const doc = await fetchJson<DocDetail>(`/docs/${DOC}`);
  const [, text, cite] = /^([\s\S]+)\n\n\[([^\]]+)\]$/.exec(copied)!;
  expect(text).toMatch(/^## /);
  expect(doc.body.replaceAll("\r\n", "\n")).toContain(text);
  expect(cite.startsWith(`${doc.path}#`)).toBe(true);
});

test("the change check shows the typed line, and the review card counts it", async ({ page, request }) => {
  const line = "A line only this test types.";
  await login(page, "dave");
  await openDoc(page, `${DOC}&edit=1`);
  const editor = page.getByLabel("Document text");
  await editor.click();
  await expect(page).not.toHaveURL(/edit=1/);
  await page.keyboard.press("Control+End");
  await page.keyboard.type(`\n${line}`);
  await expect(page.getByText("A reviewer checks it before it goes live.")).toBeVisible();
  await page.getByText("See what you changed").click();
  await expect(page.getByRole("table")).toContainText(line);
  await page.getByLabel("What did you change and why?").fill("A reason to read");
  await page.getByRole("button", { name: "Send for review" }).click();
  const id = await sentProposal(page);

  const [proposal, doc] = await Promise.all([fetchJson<Proposal>(`/proposals/${id}`), fetchJson<DocDetail>(`/docs/${DOC}`)]);
  const { added, removed } = countChanges(lineDiff(doc.raw, proposal.content));
  await login(page, "rita");
  await page.goto(`/p/${state().projects.sample}/review`);
  const card = page.locator(".review-card", { hasText: "A reason to read" });
  await expect(card).toContainText("Dave suggested a change");
  await expect(card.locator("[data-added]")).toHaveAttribute("data-added", String(added));
  await expect(card.locator("[data-added]")).toHaveAttribute("data-removed", String(removed));
  await expect(card.getByRole("table")).toHaveCount(0);
  await card.getByRole("button", { name: "See the change" }).click();
  await expect(card.getByRole("table")).toContainText(line);

  const { apiUrl, tokens, projects } = state();
  const r = await request.post(`${apiUrl}/api/projects/${projects.sample}/proposals/${id}/reject`, {
    headers: { Authorization: `Bearer ${tokens.rita}` }, data: { reason: "e2e cleanup" },
  });
  expect(r.ok()).toBeTruthy();
});

test("naming a new doc like an existing one lists it, and an outline fills an empty body", async ({ page }) => {
  const doc = await fetchJson<DocDetail>(`/docs/${DOC}`);
  await login(page, "dave");
  await page.goto(`/p/${state().projects.sample}?new=1&type=guide`);
  await page.getByLabel("Title", { exact: true }).fill(doc.title);
  await page.getByLabel("What should it say?").focus();
  await expect(page.getByRole("list", { name: "You may already have this" }).getByRole("link", { name: doc.title })).toBeVisible();
  await page.getByRole("button", { name: "Use an outline" }).click();
  await expect(page.getByLabel("What should it say?")).toHaveValue(/## Goal[\s\S]+## Steps[\s\S]+## Check it worked/);
  await expect(page.getByRole("button", { name: "Use an outline" })).toHaveCount(0);
});
