import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { login, openDoc } from "./helpers";

// T1-06 (NFR-04, WCAG 2.2 AA): zero axe-core violations in every reader state, in both colour schemes.
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function expectClean(page: Page, label: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const report = violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
  expect(report, `axe violations on ${label}`).toEqual([]);
}

for (const scheme of ["light", "dark"] as const) {
  test(`no axe violations, ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });

    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Pro-Dox" })).toBeVisible();
    await expectClean(page, "start page, signed out");

    await login(page, "alice");
    await expectClean(page, "home");

    await openDoc(page, "REQ-104");
    await expect(page.locator(".doc-title")).toBeVisible();
    await expect(page.getByRole("link", { name: /Review changes/ })).toBeVisible();
    await expectClean(page, "reader");

    await page.getByRole("button", { name: "Suggest an edit" }).click();
    await expect(page.getByLabel("Document text")).toBeVisible();
    await expectClean(page, "reader, editor open");

    await openDoc(page, "REQ-104");
    await expect(page.getByRole("link", { name: /Review changes/ })).toBeVisible();
    await page.keyboard.press("Control+k");
    const box = page.getByRole("combobox", { name: "Search query" });
    await expect(box).toBeFocused();
    await expectClean(page, "search palette, empty");
    await box.fill("charge");
    await expect(page.getByRole("listbox", { name: "Results" }).getByRole("option").first()).toBeVisible();
    await expectClean(page, "search palette, results");
    await page.keyboard.press("Escape");

    await openDoc(page, "REQ-104");
    await page.getByRole("button", { name: "Mark as replaced" }).click();
    await expect(page.getByRole("dialog", { name: /Mark as replaced/ })).toBeVisible();
    await expectClean(page, "confirm dialog");
    await page.keyboard.press("Escape");

    await page.getByRole("link", { name: "New document" }).click();
    await expect(page.getByRole("heading", { name: "New document" })).toBeVisible();
    await expectClean(page, "new document form");

    await page.getByRole("link", { name: /Review changes/ }).click();
    await expect(page.getByRole("heading", { name: "Review changes" })).toBeVisible();
    await expectClean(page, "review queue");
  });
}

test("phone width: the menu opens as a drawer and stays accessible", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "rita");
  await expectClean(page, "home, phone");
  await openDoc(page, "REQ-104");
  await expect(page.locator(".doc-title")).toBeVisible();
  await expect(page.getByRole("link", { name: /Review changes/ })).toBeHidden();
  await page.getByRole("button", { name: "Open menu" }).click();
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByRole("link", { name: /Review changes/ })).toBeVisible();
  // Let the slide-in finish: axe measures contrast on the half-faded drawer otherwise.
  await expect(drawer).toHaveCSS("opacity", "1");
  await expectClean(page, "reader, phone drawer open");
  await drawer.getByRole("link", { name: /Review changes/ }).click();
  await expect(page.getByRole("heading", { name: "Review changes" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
