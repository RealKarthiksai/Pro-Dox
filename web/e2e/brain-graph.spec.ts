import { expect, test } from "@playwright/test";
import { state } from "./helpers";

// The numbers on the home page come from this route: every dot is a real doc and the total is their sum.
test("the project graph lists real docs and their token total", async ({ request }) => {
  const { apiUrl, projects, tokens } = state();
  const res = await request.get(`${apiUrl}/api/projects/${projects.sample}/graph`, { headers: { Authorization: `Bearer ${tokens.alice}` } });
  expect(res.ok()).toBeTruthy();
  const graph = (await res.json()) as { nodes: { doc_id: string; tokens: number }[]; total_tokens: number };
  expect(graph.nodes.map((n) => n.doc_id)).toContain("REQ-104");
  expect(graph.total_tokens).toBeGreaterThan(0);
  expect(graph.total_tokens).toBe(graph.nodes.reduce((sum, n) => sum + n.tokens, 0));
});
