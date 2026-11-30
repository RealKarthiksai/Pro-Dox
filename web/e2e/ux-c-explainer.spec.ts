import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { login, openDoc, state } from "./helpers";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

test("how it works: signed out, readable and axe clean", async ({ page }) => {
  await page.goto("/how-it-works");
  await expect(page.getByRole("heading", { name: "How Pro-Dox finds the right answer" })).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
});

test("how it works: Try it explains why a result matched", async ({ page }) => {
  await login(page, "alice");
  await page.goto("/how-it-works");
  await page.getByLabel("Repo to search").selectOption(state().projects.sample);
  await page.getByLabel("Your question").fill("charge");
  await page.getByRole("button", { name: "Try it" }).click();
  await expect(page.getByLabel("Why each result matched").getByText(/Exact words|Meaning/).first()).toBeVisible();
});

test("search palette: Ask lists the passages an agent would read", async ({ page }) => {
  await login(page, "alice");
  await openDoc(page, "REQ-104");
  await page.keyboard.press("Control+k");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await page.getByLabel("Ask about this repo").fill("charge");
  await page.getByLabel("Ask about this repo").press("Enter");
  await expect(page.getByRole("list", { name: "Passages" }).getByRole("listitem").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy as prompt for my agent" })).toBeVisible();
});
