import React from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/inter/400.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import { WebApp } from "./WebApp.jsx";
import { takeDriveCallback } from "./driveConnection.js";
import { connectSupabase } from "./supabase.js";
import "./web.css";
import "./cashier.css";
import "./payment.css";

const driveCallback = takeDriveCallback(window);
const driveEnabled = import.meta.env.VITE_POS_DRIVE_BACKUP === "1";
let client;
try {
  client = connectSupabase(import.meta.env);
} catch {
  client = null;
}

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <WebApp client={client} driveEnabled={driveEnabled} driveCallback={driveCallback} />
  </React.StrictMode>,
);
