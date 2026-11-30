import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { login, state } from "./helpers";

test("create a Cursor key, see it listed, then disconnect it", async ({ page }) => {
  await login(page, "alice");
  await page.goto(`/p/${state().projects.sample}/connect`);
  await expect(page.getByRole("heading", { name: "Connect your agent" })).toBeVisible();

  await page.getByRole("radio", { name: /Cursor/ }).click();
  await page.getByRole("button", { name: "Create connection key" }).click();
  await expect(page.locator("pre", { hasText: "mcpServers" })).toBeVisible();
  await expect(page.getByText("Waiting for your agent...")).toBeVisible();

  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);

  // The seeded demo agent is also unused, so pick the row by the client we just created.
  const row = page.getByRole("listitem").filter({ hasText: "Cursor" }).filter({ hasText: "Not used yet" });
  await expect(row).toHaveCount(1);
  await row.getByRole("button", { name: "Disconnect" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Disconnect" }).click();
  await expect(row).toHaveCount(0);
});

test.describe("with motion on", () => {
  test.use({ reducedMotion: "no-preference" });

  test("the command shows at once for a shell client", async ({ page }) => {
    await login(page, "alice");
    await page.goto(`/p/${state().projects.sample}/connect`);
    await page.getByRole("button", { name: "Create connection key" }).click();
    await expect(page.locator("pre", { hasText: "claude mcp add" })).toBeVisible({ timeout: 2000 });
  });
});
