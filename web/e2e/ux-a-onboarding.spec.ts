import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers";

// UX track A: the welcome page explains Pro-Dox, local sign-in opens in a panel, home shows a hideable checklist.
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function expectClean(page: Page, label: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const report = violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
  expect(report, `axe violations on ${label}`).toEqual([]);
}

test("welcome page, local sign-in panel, checklist and its hide button", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();
  await expect(page.getByRole("heading", { name: "Pro-Dox" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in with GitHub" })).toBeVisible();
  await expectClean(page, "welcome page");

  await page.getByRole("button", { name: "Use without GitHub" }).click();
  await expect(page.getByRole("heading", { name: "Who are you?" })).toBeVisible();

  await login(page, "alice");
  await expect(page.getByRole("heading", { name: "Get started" })).toBeVisible();
  await expectClean(page, "home");

  await page.getByRole("button", { name: "Hide checklist" }).click();
  await expect(page.getByRole("heading", { name: "Get started" })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { name: /Hi Alice/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Get started" })).toHaveCount(0);
});
