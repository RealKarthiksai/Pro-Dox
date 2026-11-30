import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { STATE_FILE, type E2EState } from "./helpers";

const SERVER_DIR = path.resolve(__dirname, "..", "..", "server");

function readSeed(child: ReturnType<typeof spawn>): Promise<Omit<E2EState, "apiUrl" | "webUrl" | "pid" | "fakePid">> {
  return new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error(`API printed no demo tokens in 60 s:\n${buf}`)), 60_000);
    child.once("exit", (code) => reject(new Error(`API exited early (${code}):\n${buf}`)));
    child.stdout!.on("data", (chunk: Buffer) => {
      buf += chunk.toString();
      const end = buf.search(/^}\s*$/m);
      if (end < 0) return;
      clearTimeout(timer);
      const start = buf.indexOf("{");
      resolve(JSON.parse(buf.slice(start, end + 1)));
    });
  });
}

async function waitHealthy(url: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${url}/api/health`)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`API at ${url} did not become healthy`);
}

async function waitFake(url: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${url}/user`)).status === 401) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`fake GitHub at ${url} did not start`);
}

export default async function globalSetup(): Promise<void> {
  const apiPort = process.env.E2E_API_PORT ?? "8787";
  const webPort = process.env.E2E_WEB_PORT ?? "3787";
  const fgPort = process.env.E2E_FAKE_GITHUB_PORT ?? "8799";
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const fgUrl = `http://127.0.0.1:${fgPort}`;
  const fgRoot = fs.mkdtempSync(path.join(os.tmpdir(), "prodox-fg-"));
  // Offline GitHub stand-in: tests never talk to github.com.
  const fake = spawn("uv", ["run", "python", "scripts/fake_github.py", "--port", fgPort, "--root", fgRoot], {
    cwd: SERVER_DIR, stdio: ["ignore", "pipe", "pipe"],
  });
  fake.stdout!.resume();
  fake.stderr!.resume();
  const webUrl = `http://127.0.0.1:${webPort}`;
  const child = spawn("uv", ["run", "prodox", "serve", "--demo", "--host", "127.0.0.1", "--port", apiPort], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      PRODOX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "prodox-e2e-")),
      PRODOX_CORS_ORIGINS: `http://127.0.0.1:${webPort},http://localhost:${webPort}`,
      PRODOX_RATE_RPS: "1000",
      PRODOX_RATE_BURST: "2000",
      PRODOX_LLM_PROVIDER: "none",
      PRODOX_GITHUB_API: fgUrl,
      PRODOX_GITHUB_WEB: fgUrl,
      PRODOX_GITHUB_GIT_BASE: path.join(fgRoot, "git").replace(/\\/g, "/"),
      PRODOX_GITHUB_USE_GH: "0",
      PRODOX_GITHUB_CLIENT_ID: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr!.resume();
  try {
    const seed = await readSeed(child);
    child.stdout!.resume();
    await waitHealthy(apiUrl);
    await waitFake(fgUrl);
    // Writes are approved on save by default; the T1-05 lifecycle exercises the review queue, so turn review on.
    const patched = await fetch(`${apiUrl}/api/projects/${seed.projects.sample}/settings`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${seed.tokens.alice}`, "Content-Type": "application/json" },
      body: JSON.stringify({ require_human_approval: true }),
    });
    if (!patched.ok) throw new Error(`could not require human approval: ${patched.status} ${await patched.text()}`);
    const state: E2EState = { ...seed, apiUrl, webUrl, pid: child.pid!, fakePid: fake.pid! };
    fs.writeFileSync(STATE_FILE, JSON.stringify(state));
  } catch (err) {
    killTree(child.pid!);
    killTree(fake.pid!);
    throw err;
  }
}

function killTree(pid: number): void {
  if (process.platform === "win32") spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  else process.kill(pid);
}
