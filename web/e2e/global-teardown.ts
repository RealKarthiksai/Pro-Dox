import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { STATE_FILE, type E2EState } from "./helpers";

export default async function globalTeardown(): Promise<void> {
  if (!fs.existsSync(STATE_FILE)) return;
  const { pid, fakePid } = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as E2EState;
  for (const id of [pid, fakePid]) {
    // uv spawns a child python, so the whole tree has to go on Windows.
    if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(id), "/T", "/F"], { stdio: "ignore" });
    else {
      try {
        process.kill(id);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
      }
    }
  }
  fs.rmSync(STATE_FILE, { force: true });
}
