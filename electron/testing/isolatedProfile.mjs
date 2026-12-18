import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { getDatabasePath } from "../database/database.mjs";

export const ISOLATED_PREFIX = "fiambreria-fede-isolated-test-";
export const ISOLATED_ENV = "POS_FIAMBRERIA_ISOLATED_MODE";
export const ISOLATED_PATH_ENV = "POS_FIAMBRERIA_ISOLATED_PROFILE";
const MARKER = ".isolated-profile.json";
const MESSAGE = "Operación bloqueada en Perfil de prueba aislado.";

export function resolveIsolatedMode({ argv = process.argv, env = process.env, isPackaged = false } = {}) {
  const flag = argv.includes("--isolated-test-profile");
  const requested = flag || argv.includes("--drop-adjustment-response") || env[ISOLATED_ENV] === "1" || Boolean(env[ISOLATED_PATH_ENV]);
  if (!requested) return false;
  if (isPackaged) throw new Error("El perfil aislado no está permitido en una aplicación empaquetada.");
  if (!flag || env[ISOLATED_ENV] !== "1") throw new Error("El perfil aislado requiere comando y entorno explícitos.");
  if (argv.includes("--temporary-test-mode") || env.POS_FIAMBRERIA_TEMP_MODE === "1") throw new Error("Los perfiles temporal y aislado no pueden combinarse.");
  return true;
}

export function defaultIsolatedProfile(projectRoot, tempRoot = os.tmpdir()) {
  const id = createHash("sha256").update(fs.realpathSync.native(projectRoot)).digest("hex").slice(0, 16);
  return path.join(tempRoot, `${ISOLATED_PREFIX}${id}`);
}

function inside(child, parent) {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function assertNoLinks(target) {
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink !== 1)) throw new Error("El perfil aislado no admite enlaces simbólicos ni archivos compartidos.");
  if (stat.isDirectory()) for (const name of fs.readdirSync(target)) assertNoLinks(path.join(target, name));
  else if (!stat.isFile()) throw new Error("El perfil aislado contiene un archivo no permitido.");
}

export function prepareIsolatedProfile({ profilePath, normalUserDataPath, projectRoot, tempRoot = os.tmpdir() }) {
  if (!profilePath || !normalUserDataPath || !path.isAbsolute(profilePath)) throw new Error("La ruta del perfil aislado debe ser absoluta.");
  const root = fs.realpathSync.native(tempRoot);
  const candidate = path.resolve(profilePath);
  // A direct child avoids traversing untrusted intermediate directories/junctions.
  if (path.dirname(candidate) !== root || !new RegExp(`^${ISOLATED_PREFIX}[a-zA-Z0-9_-]+$`).test(path.basename(candidate))) {
    throw new Error("El perfil aislado debe tener el prefijo requerido y estar dentro del directorio temporal.");
  }
  const normal = fs.existsSync(normalUserDataPath) ? fs.realpathSync.native(normalUserDataPath) : path.resolve(normalUserDataPath);
  if (inside(candidate, normal) || inside(normal, candidate)) throw new Error("El perfil aislado no puede reutilizar el perfil normal.");
  const marker = JSON.stringify({ version: 1, kind: "fiambreria-fede-isolated-test", project: fs.realpathSync.native(projectRoot) });
  let existing;
  try { existing = fs.lstatSync(candidate); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  if (existing) {
    if (!existing.isDirectory() || existing.isSymbolicLink()) throw new Error("La ruta aislada no puede ser un enlace ni un archivo.");
    assertNoLinks(candidate);
    if (!fs.existsSync(path.join(candidate, MARKER)) || fs.readFileSync(path.join(candidate, MARKER), "utf8") !== marker) {
      throw new Error("El directorio existente no pertenece a este perfil de prueba aislado.");
    }
  } else {
    fs.mkdirSync(candidate, { mode: 0o700 });
    fs.writeFileSync(path.join(candidate, MARKER), marker, { flag: "wx", mode: 0o600 });
  }
  return { userDataPath: candidate, databasePath: getDatabasePath(candidate) };
}

export function applyIsolatedProfile(app, { projectRoot, env = process.env, tempRoot = os.tmpdir() }) {
  if (app.isPackaged) throw new Error("El perfil aislado no está permitido en producción.");
  const paths = prepareIsolatedProfile({
    profilePath: env[ISOLATED_PATH_ENV] || defaultIsolatedProfile(projectRoot, fs.realpathSync.native(tempRoot)),
    normalUserDataPath: app.getPath("userData"), projectRoot, tempRoot,
  });
  app.setPath("userData", paths.userDataPath);
  app.setPath("sessionData", paths.userDataPath);
  app.setAppLogsPath?.(path.join(paths.userDataPath, "logs"));
  return paths;
}

// Only external/importing effects are replaced; repositories and their IPC stay normal.
export function isolatedIpcMain(ipcMain, { dropAdjustmentResponse = false } = {}) {
  let responseDropped = false;
  const blocked = new Set(["fiscal:authorize", "fiscal:recover", "fiscal:print", "system:exportCustomerDiagnostics", "migration:importMasterData", "backups:restore"]);
  return {
    handle(channel, handler) {
      if (dropAdjustmentResponse && channel === "repositories:stock:registerAdjustment") {
        ipcMain.handle(channel, async (...args) => {
          const result = await handler(...args);
          // The normal handler returns ok only after the service transaction commits.
          // Invalid requests and service failures must not consume the one-shot fault.
          if (result?.ok === true && !responseDropped) {
            responseDropped = true;
            return { ok: false, code: "INTERNAL_ERROR", error: "No pudimos confirmar el ajuste. Reintentá con los mismos datos." };
          }
          return result;
        });
        return;
      }
      ipcMain.handle(channel, blocked.has(channel) ? () => {
        if (channel.startsWith("fiscal:")) return { ok: false, error: MESSAGE };
        throw new Error(MESSAGE);
      } : handler);
    },
  };
}

export function installIsolatedWindowGuards(window, rendererRoot) {
  const root = fs.realpathSync.native(rendererRoot);
  const allowed = (url) => {
    try { return url.startsWith("file:") && inside(fs.realpathSync.native(fileURLToPath(url)), root); }
    catch { return false; }
  };
  const session = window.webContents.session;
  session.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => callback({ cancel: !allowed(details.url) }));
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, url) => { if (!allowed(url)) event.preventDefault(); });
}
