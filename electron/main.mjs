import { app, BrowserWindow, dialog, ipcMain } from "electron";
import path from "node:path";
import { createFiscalCheckoutService } from "./fiscal/checkoutService.mjs";
import { registerFiscalIpc } from "./fiscal/ipc.mjs";
import { fileURLToPath } from "node:url";
import { closeDatabase, createLiveDatabaseHandle, getDatabase, getDatabaseStatus, initializeDatabase } from "./database/database.mjs";
import { registerRepositoryIpcHandlers } from "./ipcHandlers.mjs";
import { applyTemporaryUserDataPath, removeTemporarySessionDirectory, resolveRuntimeMode, seedTemporaryTestData } from "./testing/temporaryMode.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
let mainWindow = null;
const { supportMode, temporaryTestMode } = resolveRuntimeMode();
let temporaryPaths = null;
let temporaryCleanupDone = false;

app.setName("prototipo-caja-fiambreria");
if (temporaryTestMode) {
  temporaryPaths = applyTemporaryUserDataPath(app);
  console.info(`MODO DE PRUEBA: userData temporal creado en ${temporaryPaths.tempUserDataPath}`);
}

function getRendererLocation() {
  if (process.env.VITE_DEV_SERVER_URL) {
    return { type: "url", value: process.env.VITE_DEV_SERVER_URL };
  }
  return { type: "file", value: path.join(projectRoot, "dist", "client", "index.html") };
}

function cleanupTemporarySession() {
  closeDatabase();
  if (!temporaryTestMode || !temporaryPaths?.tempUserDataPath || temporaryCleanupDone) return;
  temporaryCleanupDone = true;
  try {
    const result = removeTemporarySessionDirectory(temporaryPaths.tempUserDataPath);
    if (result.removed) console.info(`MODO DE PRUEBA: carpeta temporal eliminada ${result.path}`);
  } catch (error) {
    console.error(`MODO DE PRUEBA: no se pudo eliminar la carpeta temporal ${temporaryPaths.tempUserDataPath}: ${error.message}`);
  }
}

function registerIpcHandlers() {
  ipcMain.on("runtime:getSupportMode", (event) => {
    event.returnValue = supportMode;
  });
  ipcMain.on("runtime:getTemporaryTestMode", (event) => {
    event.returnValue = temporaryTestMode;
  });
  ipcMain.handle("database:getStatus", (_event, ...args) => {
    if (args.length > 0) {
      throw new Error("Invalid database status request.");
    }
    return getDatabaseStatus();
  });
  registerRepositoryIpcHandlers.userDataPath = app.getPath("userData");
  registerRepositoryIpcHandlers.supportMode = supportMode;
  registerRepositoryIpcHandlers.temporaryTestMode = temporaryTestMode;
  registerRepositoryIpcHandlers.dialog = dialog;
  const trustedSender = (event) =>
    Boolean(mainWindow && event.sender === mainWindow.webContents &&
      event.senderFrame === mainWindow.webContents.mainFrame);
  registerRepositoryIpcHandlers.trustedSender = trustedSender;
  registerRepositoryIpcHandlers(ipcMain, getDatabase);
  // Live handle: a backup restore reopens SQLite and the fiscal service must follow it.
  const fiscal = createFiscalCheckoutService(createLiveDatabaseHandle(getDatabase), { temporaryTestMode });
  registerFiscalIpc(ipcMain, fiscal, trustedSender);
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 768,
    minWidth: 1100,
    minHeight: 700,
    title: temporaryTestMode ? "Prototype — MODO DE PRUEBA" : "Prototype",
    show: false,
    backgroundColor: "#ffffff",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
  });

  const renderer = getRendererLocation();
  try {
    if (renderer.type === "url") {
      await mainWindow.loadURL(renderer.value);
    } else {
      await mainWindow.loadFile(renderer.value);
    }
    if (temporaryTestMode) mainWindow.setTitle("Prototype — MODO DE PRUEBA");
  } catch (error) {
    console.error(`No se pudo cargar la interfaz Electron: ${error.message}`);
    throw error;
  }
}

app.whenReady().then(async () => {
  const database = await initializeDatabase({ userDataPath: app.getPath("userData") });
  if (temporaryTestMode) {
    const seeded = seedTemporaryTestData(database);
    const integrity = Object.values(database.prepare("PRAGMA integrity_check").get() ?? {})[0];
    console.info(`MODO DE PRUEBA: fixtures temporales ${seeded.seeded ? "creados" : "ya existentes"}; integrity=${integrity}`);
  }
  registerIpcHandlers();
  await createWindow();

  app.on("activate", async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      await createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", cleanupTemporarySession);
app.on("will-quit", cleanupTemporarySession);
app.on("quit", cleanupTemporarySession);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    cleanupTemporarySession();
    app.quit();
  });
}
