import React from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/schibsted-grotesk/400.css";
import "@fontsource/schibsted-grotesk/600.css";
import "@fontsource/schibsted-grotesk/700.css";
import "@fontsource/schibsted-grotesk/900.css";
import "./web.css";
import "./cashier.css";
import "./payment.css";
import { WebApp } from "./WebApp.jsx";
import { takeDriveCallback } from "./driveConnection.js";
import { connectSupabase } from "./supabase.js";

const driveCallback = takeDriveCallback(window);
const driveEnabled = import.meta.env.VITE_POS_DRIVE_BACKUP === "1";
let client;
try {
  client = connectSupabase(import.meta.env);
} catch {
  client = null;
}

// Keeps Caja available without connection; only the published build has the worker.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  navigator.serviceWorker.register(new URL("sw.js", document.baseURI)).catch(() => {});
  // The sales not registered yet are kept in this browser: ask it not to clear them by itself.
  void navigator.storage?.persist?.().catch(() => {});
}

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <WebApp client={client} driveEnabled={driveEnabled} driveCallback={driveCallback} />
  </React.StrictMode>,
);
