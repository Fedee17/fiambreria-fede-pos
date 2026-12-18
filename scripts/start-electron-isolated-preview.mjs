import { spawn } from "node:child_process";
import electronPath from "electron";

const args = ["electron/main.mjs", "--isolated-test-profile"];
if (process.argv.includes("--drop-adjustment-response")) args.push("--drop-adjustment-response");
const childEnv = { ...process.env, POS_FIAMBRERIA_ISOLATED_MODE: "1", POS_FIAMBRERIA_TEMP_MODE: "0", VITE_DEV_SERVER_URL: "" };
for (const key of Object.keys(childEnv)) {
  if (key.toUpperCase() === "ELECTRON_RUN_AS_NODE") delete childEnv[key];
}
const child = spawn(electronPath, args, {
  cwd: process.cwd(), stdio: "inherit", shell: false,
  env: childEnv,
});
child.on("exit", (code, signal) => { if (signal) process.kill(process.pid, signal); process.exit(code ?? 0); });
child.on("error", () => { console.error("No se pudo iniciar el perfil de prueba aislado."); process.exit(1); });
