import { spawn } from "node:child_process";
import path from "node:path";

const electronBin = path.resolve("node_modules", ".bin", process.platform === "win32" ? "electron.cmd" : "electron");
const command = process.platform === "win32" ? "cmd.exe" : electronBin;
const args = process.platform === "win32"
  ? ["/c", electronBin, "electron/main.mjs", "--temporary-test-mode"]
  : ["electron/main.mjs", "--temporary-test-mode"];

const child = spawn(command, args, {
  cwd: process.cwd(),
  stdio: "inherit",
  shell: false,
  env: {
    ...process.env,
    POS_FIAMBRERIA_TEMP_MODE: "1",
  },
});

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 0);
});

child.on("error", (error) => {
  console.error(`No se pudo iniciar Electron temporal: ${error.message}`);
  process.exit(1);
});
