import { expect, test, type Page } from "@playwright/test";
import { auditLines, login, openDoc, sentProposal } from "./helpers";

// T1-05: a doc is created, reviewed, approved, rejected and deprecated, and every change is recorded.
test.describe.configure({ mode: "serial" });

const NEW_ID = "GUIDE-900";
// A colon in the title would break unquoted YAML front matter.
const NEW_TITLE = "Payments: idempotency";
const EDIT_ID = "REQ-104";
const proposals: { guide?: string; rejected?: string; approved?: string } = {};

async function proposeEdit(page: Page, note: string): Promise<string> {
  await openDoc(page, EDIT_ID);
  await page.getByRole("button", { name: "Suggest an edit" }).click();
  const editor = page.getByLabel("Document text");
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(`\n${note}\n`);
  await page.getByRole("button", { name: "Send for review" }).click();
  return sentProposal(page);
}

async function reviewCard(page: Page, text: string) {
  await page.getByRole("link", { name: /Review changes/ }).click();
  const card = page.locator(".review-card", { hasText: text, has: page.getByRole("button", { name: "See the change" }) });
  await expect(card).toHaveCount(1);
  return card;
}

test("developer proposes a new guide", async ({ page }) => {
  await login(page, "dave");
  await openDoc(page);
  await page.getByRole("link", { name: "New document" }).click();
  await page.getByRole("button", { name: /^Guide/ }).click();
  await page.getByLabel("Title", { exact: true }).fill(NEW_TITLE);
  await page.getByText("Advanced").click();
  // The reference is made from the title; set it explicitly so later steps can find the document.
  await page.getByLabel("Reference", { exact: true }).fill(NEW_ID);
  await expect(page.getByLabel("Owner", { exact: true })).toHaveValue("dave@acme.test");
  await page.getByLabel("Owner", { exact: true }).fill("shop-team");
  await page.getByRole("button", { name: "Send for review" }).click();
  proposals.guide = await sentProposal(page);
});

test("a viewer cannot edit or create", async ({ page }) => {
  await login(page, "victor");
  await openDoc(page, EDIT_ID);
  await expect(page.locator(".doc-title")).toBeVisible();
  await expect(page.getByRole("button", { name: "Suggest an edit" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "New document" })).toHaveCount(0);
});

test("reviewer approves the guide and it reads as approved", async ({ page }) => {
  await login(page, "rita");
  await openDoc(page);
  const card = await reviewCard(page, NEW_ID);
  await card.getByRole("button", { name: "See the change" }).click();
  await expect(card.getByRole("table")).toContainText(`id: ${NEW_ID}`);
  await card.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("Approved. It's now live.")).toBeVisible();

  await openDoc(page, NEW_ID);
  await expect(page.locator(".doc-title")).toHaveText(NEW_TITLE);
  const meta = page.locator(".doc-meta");
  await expect(meta.locator(".pill")).toHaveText("Approved");
  await expect(meta).toContainText("Version 1");
  await expect(meta.locator(".chip")).toHaveText(new RegExp(`prodox/${proposals.guide}`));
});

test("a rejected edit leaves the document untouched", async ({ page }) => {
  await login(page, "dave");
  proposals.rejected = await proposeEdit(page, "First edit, to be rejected.");

  await login(page, "rita");
  await openDoc(page);
  const card = await reviewCard(page, EDIT_ID);
  await card.getByRole("button", { name: "Request changes" }).click();
  await expect(page.getByText("Sent back. Nothing was changed.")).toBeVisible();

  await openDoc(page, EDIT_ID);
  await expect(page.locator(".doc-meta")).toContainText("Version 1");
  await expect(page.locator(".prose")).not.toContainText("First edit, to be rejected.");
});

test("an approved edit becomes version 2", async ({ page }) => {
  await login(page, "dave");
  proposals.approved = await proposeEdit(page, "Second edit, to be approved.");

  await login(page, "rita");
  await openDoc(page);
  const card = await reviewCard(page, EDIT_ID);
  await card.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("Approved. It's now live.")).toBeVisible();

  await openDoc(page, EDIT_ID);
  await expect(page.locator(".doc-meta")).toContainText("Version 2");
  await expect(page.locator(".prose")).toContainText("Second edit, to be approved.");
});

test("reviewer deprecates the guide", async ({ page }) => {
  await login(page, "rita");
  await openDoc(page, NEW_ID);
  await page.getByRole("button", { name: "Mark as no longer used" }).click();
  const dialog = page.getByRole("dialog", { name: /Mark as no longer used/ });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator(".doc-meta .pill")).toHaveText("Approved");

  await page.getByRole("button", { name: "Mark as no longer used" }).click();
  await dialog.getByRole("button", { name: "Yes, mark as no longer used" }).click();
  await expect(page.locator(".doc-meta .pill")).toHaveText("No longer used");
  await expect(page.getByRole("button", { name: "Mark as no longer used" })).toHaveCount(0);
});

test("the audit log records every change by id", async ({ request }) => {
  const { guide, rejected, approved } = proposals;
  const ids = new Set([guide, rejected, approved, NEW_ID]);
  const log = (await auditLines(request)).filter((e) => ids.has(e.target) || ids.has(e.detail.doc_id as string));
  // Deprecating a published doc is committed through a synthetic proposal, which logs its own "approve" (status deprecated).
  const deprecation = log.filter((e) => e.action === "approve" && e.detail.status === "deprecated");
  expect(deprecation).toHaveLength(1);
  expect(deprecation[0].detail.doc_id).toBe(NEW_ID);
  const seen = log.filter((e) => !deprecation.includes(e)).map((e) => `${e.action}:${e.target}`).sort();
  expect(seen, JSON.stringify(log)).toEqual(
    [
      `propose:${guide}`, `propose:${rejected}`, `propose:${approved}`,
      `approve:${guide}`, `approve:${approved}`,
      `reject:${rejected}`,
      `transition:${NEW_ID}`,
    ].sort(),
  );
  const detailOf = (action: string, target: string) => log.find((e) => e.action === action && e.target === target)?.detail;
  expect(detailOf("propose", guide!)?.doc_id).toBe(NEW_ID);
  expect(detailOf("propose", rejected!)?.doc_id).toBe(EDIT_ID);
  expect(detailOf("approve", approved!)?.doc_id).toBe(EDIT_ID);
  expect(detailOf("transition", NEW_ID)).toMatchObject({ from: "approved", to: "deprecated" });
});
