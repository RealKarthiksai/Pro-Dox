import { expect, test } from "@playwright/test";
import { login, state } from "./helpers";

// T1-07: people sign in by clicking their name; once they set a password they leave the picker and must type it.
test("picker sign-in, set a password, sign out, sign back in with the password", async ({ page, request }) => {
  const s = state();
  // A fresh person, so the shared demo users stay passwordless for the other specs.
  const added = await request.post(`${s.apiUrl}/api/projects/${s.projects.sample}/members`, {
    headers: { Authorization: `Bearer ${s.tokens.alice}` },
    data: { email: "pat@acme.test", name: "Pat", role: "viewer" },
  });
  expect(added.ok()).toBeTruthy();

  await page.goto("/");
  await page.getByRole("button", { name: "Use without GitHub" }).click();
  await expect(page.getByRole("heading", { name: "Who are you?" })).toBeVisible();
  await expect(page.getByText("pdx_")).toHaveCount(0);
  await page.getByRole("button", { name: /^Pat / }).click();
  await expect(page.getByRole("heading", { name: /Hi Pat/ })).toBeVisible();

  await page.getByRole("button", { name: /^Account: Pat/ }).click();
  await page.getByRole("menuitem", { name: "Set password" }).click();
  await page.getByLabel(/New password/).fill("pat-secret-1");
  await page.getByLabel("Type it again").fill("pat-secret-1");
  await page.getByRole("button", { name: "Save password" }).click();
  await expect(page.getByText(/Password saved/)).toBeVisible();

  await page.getByRole("button", { name: /^Account: Pat/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Who are you?" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Pat / })).toHaveCount(0);
  expect(await page.evaluate(() => window.localStorage.getItem("prodox.token"))).toBeNull();

  await page.getByLabel("Email").fill("pat@acme.test");
  await page.getByLabel("Password", { exact: true }).fill("wrong-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText("Wrong email or password")).toBeVisible();

  await page.getByLabel("Password", { exact: true }).fill("pat-secret-1");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: /Hi Pat/ })).toBeVisible();
});

test("signing out revokes the session token", async ({ page, request }) => {
  await login(page, "victor");
  const token = await page.evaluate(() => window.localStorage.getItem("prodox.token"));
  await page.getByRole("button", { name: /^Account: Victor/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Who are you?" })).toBeVisible();
  const me = await request.get(`${state().apiUrl}/api/me`, { headers: { Authorization: `Bearer ${token}` } });
  expect(me.status()).toBe(401);
});

test("the word the home page suggests finds documents and opens one at its section", async ({ page }) => {
  await login(page, "rita");
  const box = page.getByRole("searchbox", { name: "Search all documents" });
  const suggested = /e\.g\. (\w+)/.exec((await box.getAttribute("placeholder")) ?? "")![1];
  await expect(page.getByText(new RegExp(`like “${suggested}”`))).toBeVisible();
  await box.fill(suggested);
  const results = page.getByRole("list", { name: "Search results" }).getByRole("link");
  await expect(results.first()).toBeVisible();
  await results.first().click();
  await expect(page.locator(".doc-title")).toBeVisible();
});

test("a requirement in vague words gets a plain-language explanation", async ({ page }) => {
  await login(page, "dave");
  await page.goto(`/p/${state().projects.sample}?new=1`);
  await page.getByRole("button", { name: /^Requirement/ }).click();
  await expect(page.getByText(/Use “shall” or “must”/)).toBeVisible();
  await page.getByLabel("Title", { exact: true }).fill("Quick pages");
  await page.getByLabel("What should it say?").fill("Pages should be fast.");
  await page.getByLabel(/How do we check it/).fill("Someone looks at it");
  await page.getByRole("button", { name: "Send for review" }).click();
  await expect(page.getByText(/“fast” is too vague/)).toBeVisible();
  await expect(page.getByText(/using “shall” or “must”/)).toBeVisible();
  await expect(page.getByText("vague word 'fast'")).toHaveCount(0);
});
