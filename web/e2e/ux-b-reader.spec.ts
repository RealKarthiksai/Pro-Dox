import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

// UX track B: the repo overview shows the README first with a real excerpt; the reader has "On this page".
test("repo overview: README first with an excerpt, reader has a table of contents", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in with GitHub" }).click();
  await page.getByLabel("GitHub token").fill("test-token");
  await page.getByRole("button", { name: "Connect GitHub" }).click();
  await expect(page.getByRole("heading", { name: /^Hi / })).toBeVisible();
  await page.getByRole("button", { name: "Open octo/hello-docs" }).click();
  await expect(page.getByRole("heading", { name: "octo/hello-docs", level: 1 })).toBeVisible({ timeout: 120_000 });

  const start = page.getByRole("region", { name: "Start here" });
  await expect(start.getByRole("link", { name: /Hello docs/ })).toBeVisible();
  await expect(start.getByText("Welcome to the hello service.")).toBeVisible();
  await expect(start.getByText(/min read/)).toBeVisible();
  await expect(page.getByText(/\(generated\)/)).toHaveCount(0);

  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);

  await page.getByRole("link", { name: "New doc" }).click();
  await page.getByLabel("Title", { exact: true }).fill("Reader rules");
  await page.getByLabel("What should it say?").fill("Intro.\n\n## Reviews\n\nWithin one day.\n\n## Releases\n\nOn Fridays.");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/is saved on this computer/)).toBeVisible();
  await page.getByRole("link", { name: "Back to docs" }).click();
  await page.getByRole("link", { name: /Reader rules/ }).click();
  await expect(page.locator(".doc-title")).toBeVisible();
  await expect(page.locator('nav[aria-label="On this page"]')).toBeAttached();
  await expect(page.getByRole("link", { name: "Back to docs" })).toBeVisible();
});
