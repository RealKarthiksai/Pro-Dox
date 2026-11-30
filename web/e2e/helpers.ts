import { expect, type APIRequestContext, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

export const STATE_FILE = path.resolve(__dirname, ".state.json");

export interface E2EState {
  apiUrl: string;
  webUrl: string;
  pid: number;
  fakePid: number;
  org: string;
  projects: { sample: string; other: string };
  tokens: { alice: string; rita: string; dave: string; victor: string };
  agent_token: string;
}

export function state(): E2EState {
  return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as E2EState;
}

export type Who = keyof E2EState["tokens"];

/** "rita" -> "Rita", the name shown on the sign-in picker. */
export const nameOf = (who: Who): string => who[0].toUpperCase() + who.slice(1);

/** Sign in the way a person would: click your name on the "Who are you?" picker. */
export async function login(page: Page, who: Who): Promise<void> {
  await page.goto("/");
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();
  await page.getByRole("button", { name: "Use without GitHub" }).click();
  await page.getByRole("button", { name: new RegExp(`^${nameOf(who)} `) }).click();
  await expect(page.getByRole("heading", { name: new RegExp(`Hi ${nameOf(who)}`) })).toBeVisible();
}

/** The proposal id behind the "sent for review" notice (kept out of the visible text). */
export async function sentProposal(page: Page): Promise<string> {
  const notice = page.getByRole("status").filter({ hasText: /sent for review/ });
  await expect(notice).toBeVisible();
  const id = await notice.getAttribute("data-proposal-id");
  expect(id).toMatch(/^prop_/);
  return id!;
}

/** Open the sample project reader on a document (or the default one). */
export async function openDoc(page: Page, docId?: string): Promise<void> {
  const { projects } = state();
  await page.goto(`/p/${projects.sample}${docId ? `?doc=${docId}` : ""}`);
}

export interface AuditEntry {
  action: string;
  target: string;
  detail: Record<string, unknown>;
}

/** The project audit log as parsed NDJSON; `detail` is decoded from its stored JSON string. */
export async function auditLines(request: APIRequestContext): Promise<AuditEntry[]> {
  const s = state();
  const res = await request.get(`${s.apiUrl}/api/projects/${s.projects.sample}/audit`, {
    headers: { Authorization: `Bearer ${s.tokens.alice}` },
  });
  expect(res.ok()).toBeTruthy();
  return (await res.text()).split("\n").filter(Boolean).map((l) => {
    const row = JSON.parse(l) as { action: string; target: string; detail: string | null };
    return { action: row.action, target: row.target, detail: row.detail ? JSON.parse(row.detail) : {} };
  });
}
