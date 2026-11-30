import { expect, test } from "@playwright/test";

// T8-01: sign in with a GitHub token (fake GitHub), find a repo card, open it, read the README,
// change a doc's format, check the formats in Settings, write a new doc and publish it as a pull request.
test("GitHub sign-in, repo cards, plain docs, formats, new doc and publish", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in with GitHub" }).click();
  await page.getByLabel("GitHub token").fill("test-token");
  await page.getByRole("button", { name: "Connect GitHub" }).click();
  await expect(page.getByRole("heading", { name: /^Hi / })).toBeVisible();

  await page.getByRole("searchbox", { name: "Search your repos" }).fill("hello");
  await expect(page.getByRole("button", { name: "Open octo/secret-notes" })).toHaveCount(0);
  await page.getByRole("button", { name: "Open octo/hello-docs" }).click();
  await expect(page.getByRole("heading", { name: "octo/hello-docs", level: 1 })).toBeVisible({ timeout: 120_000 });

  await page.getByRole("link", { name: /Hello docs/ }).click();
  await expect(page.getByText("Welcome to the hello service.")).toBeVisible();
  await expect(page.getByTestId("doc-format")).toHaveText("Plain Markdown");

  await page.getByRole("link", { name: "Back to docs" }).click();
  await page.getByRole("link", { name: /Setup guide/ }).click();
  await page.getByText("Format options").click();
  await page.getByLabel("New format").selectOption("runbook");
  await page.getByRole("button", { name: "Change format" }).click();
  await expect(page.getByTestId("doc-format")).toHaveText("Runbook");

  await page.getByRole("link", { name: "Back to docs" }).click();
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Document formats" })).toBeVisible();
  const formats = page.getByRole("list", { name: "Document formats" });
  await expect(formats.getByRole("heading", { name: "Plain Markdown" })).toBeVisible();
  await expect(formats.getByRole("heading", { name: "Runbook" })).toBeVisible();
  await page.getByRole("link", { name: "Back to the repo" }).click();

  await page.getByRole("link", { name: "New doc" }).click();
  await page.getByLabel("Title", { exact: true }).fill("Team rules");
  await page.getByLabel("What should it say?").fill("Be kind. Review within one day.");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/is saved on this computer/)).toBeVisible();
  await page.getByRole("link", { name: "Back to docs" }).click();
  await page.getByRole("link", { name: /Team rules/ }).click();

  await page.getByRole("button", { name: "Publish to GitHub" }).click();
  await expect(page.getByRole("link", { name: "open it on GitHub" })).toHaveAttribute("href", /\/octo\/hello-docs\/pull\/\d+$/);
});
