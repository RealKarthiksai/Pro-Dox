import { expect, test, type Page } from "@playwright/test";
import { state } from "./helpers";

// T1-06: the reader is fully usable from the keyboard with a visible focus indicator.
async function tabUntil(page: Page, match: string, max = 40): Promise<void> {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    const hit = await page.evaluate((m) => {
      const el = document.activeElement as HTMLElement | null;
      return Boolean(el && (el.id === m || el.getAttribute("href") === m));
    }, match);
    if (hit) return;
  }
  throw new Error(`Tab never reached ${match}`);
}

test("sign in, open a project, search and read without a mouse", async ({ page }) => {
  const { tokens, projects } = state();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Pro-Dox" })).toBeVisible();

  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await tabUntil(page, "use-local");
  await page.keyboard.press("Enter");
  // The one flow that still uses a pasted token (admins and agents), behind the Advanced disclosure.
  await tabUntil(page, "advanced-token");
  await page.keyboard.press("Enter");
  await tabUntil(page, "token");
  await page.keyboard.type(tokens.alice);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: /Hi Alice/ })).toBeVisible();

  await tabUntil(page, `/p/${projects.sample}`);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("link", { name: /Review changes/ })).toBeVisible();
  await expect(page.locator(".doc-title")).toBeVisible();

  await page.keyboard.press("Control+k");
  const box = page.getByRole("combobox", { name: "Search query" });
  await expect(box).toBeFocused();
  await page.keyboard.type("charge");
  await expect(page.getByRole("listbox", { name: "Results" }).getByRole("option").nth(1)).toBeVisible();
  await page.keyboard.press("ArrowDown");
  const chosen = page.getByRole("listbox", { name: "Results" }).locator('[role="option"][aria-selected="true"]');
  await expect(box).toHaveAttribute("aria-activedescendant", (await chosen.getAttribute("id"))!);
  const docId = (await chosen.getAttribute("data-doc"))!;
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`doc=${docId}`));
  await expect(page.locator(".doc-meta")).toContainText(docId);

  await page.keyboard.press("Control+k");
  await expect(box).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Focus may start on <body> once the closed dialog's opener is gone, so only count real tab stops.
  for (let i = 0; i < 12; i++) {
    do await page.keyboard.press("Tab");
    while (await page.evaluate(() => document.activeElement === document.body));
    const { outline, tag } = await page.evaluate(() => {
      const el = document.activeElement!;
      return { outline: getComputedStyle(el).outlineStyle, tag: `${el.tagName.toLowerCase()}#${el.id}.${el.className} ${el.textContent?.slice(0, 30)}` };
    });
    expect(outline, `focus ring on tab stop ${i + 1}: ${tag}`).not.toBe("none");
  }
});
