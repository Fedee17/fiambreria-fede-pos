import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";

test("Electron runtime opens SQLite, runs migrations once and reads written metadata", () => {
  const electronBin = path.resolve("node_modules", ".bin", process.platform === "win32" ? "electron.cmd" : "electron");
  const smokeScript = path.resolve("scripts", "electron-sqlite-smoke.mjs");
  const command = process.platform === "win32" ? "cmd.exe" : electronBin;
  const args = process.platform === "win32" ? ["/c", electronBin, smokeScript] : [smokeScript];
  const result = spawnSync(command, args, {
    cwd: process.cwd(),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    encoding: "utf8",
  });

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
