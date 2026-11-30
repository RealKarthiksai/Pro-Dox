import { expect, test, type Browser, type Page } from "@playwright/test";
import { login, openDoc, sentProposal, state, type Who } from "./helpers";

// D-11: two people edit one document at the same time, see each other's text, and propose the merged result.
const DOC_ID = "REQ-105";
const LINES = { rita: "Rita adds this line live.", dave: "Dave adds this line live." };

async function openEditor(browser: Browser, who: Who): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await login(page, who);
  await openDoc(page, DOC_ID);
  await page.getByRole("button", { name: "Suggest an edit" }).click();
  await expect(page.getByLabel("Document text")).toBeVisible();
  return page;
}

async function typeAtEnd(page: Page, line: string): Promise<void> {
  await page.getByLabel("Document text").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(`\n${line}`);
}

test("two people co-edit a document and propose the merged text", async ({ browser, request }) => {
  const rita = await openEditor(browser, "rita");
  const dave = await openEditor(browser, "dave");
  await expect(rita.getByText("Also editing:")).toContainText("Dave");

  await typeAtEnd(rita, LINES.rita);
  await expect(dave.getByLabel("Document text")).toContainText(LINES.rita);
  await typeAtEnd(dave, LINES.dave);
  await expect(rita.getByLabel("Document text")).toContainText(LINES.dave);

  await dave.getByLabel("What did you change and why?").fill("Co-edited with Rita");
  await dave.getByRole("button", { name: "Send for review" }).click();
  const id = await sentProposal(dave);

  const s = state();
  const headers = { Authorization: `Bearer ${s.tokens.rita}` };
  const base = `${s.apiUrl}/api/projects/${s.projects.sample}/proposals/${id}`;
  const res = await request.get(base, { headers });
  expect(res.ok()).toBeTruthy();
  const content = ((await res.json()) as { content: string }).content;
  for (const line of Object.values(LINES)) expect(content.split(line).length - 1).toBe(1);

  const rejected = await request.post(`${base}/reject`, { headers, data: { reason: "D-11 e2e cleanup" } });
  expect(rejected.ok()).toBeTruthy();
  await rita.context().close();
  await dave.context().close();
});
