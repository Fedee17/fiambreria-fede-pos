import { spawn } from "node:child_process";
import http from "node:http";

const port = process.env.VITE_PORT || "5173";
const url = `http://127.0.0.1:${port}`;
const npmCommand = process.platform === "win32" ? "cmd.exe" : "npm";
const npmArgs = process.platform === "win32"
  ? ["/c", "npm", "run", "dev:vite", "--", "--host", "127.0.0.1", "--port", port]
  : ["run", "dev:vite", "--", "--host", "127.0.0.1", "--port", port];
const electronCommand = process.platform === "win32" ? "cmd.exe" : "npx";
const electronArgs = process.platform === "win32"
  ? ["/c", "npx", "electron", "electron/main.mjs"]
  : ["electron", "electron/main.mjs"];

function waitForServer(targetUrl, timeoutMs = 30000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const request = http.get(targetUrl, (response) => {
        response.resume();
        resolve();
      });
      request.on("error", () => {
        if (Date.now() - started > timeoutMs) {
          reject(new Error(`Vite no respondió en ${targetUrl}`));
          return;
        }
        setTimeout(check, 500);
      });
    };
    check();
  });
}

const vite = spawn(npmCommand, npmArgs, {
  stdio: "inherit",
  shell: false,
});

try {
  await Promise.race([
    waitForServer(url),
    new Promise((_, reject) => {
      vite.once("exit", (code) => reject(new Error(`Vite terminó antes de iniciar el servidor (código ${code ?? 0}).`)));
    }),
  ]);
  const electron = spawn(electronCommand, electronArgs, {
    stdio: "inherit",
    shell: false,
    env: { ...process.env, VITE_DEV_SERVER_URL: url },
  });
  electron.on("exit", (code) => {
    vite.kill();
    process.exit(code ?? 0);
  });
} catch (error) {
  vite.kill();
  console.error(error.message);
  process.exit(1);
}
