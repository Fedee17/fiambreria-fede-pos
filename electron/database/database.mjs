import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runMigrations, SCHEMA_VERSION } from "./migrations.mjs";

const DATABASE_ENGINE = "node:sqlite";
let database = null;
let databasePath = null;
let currentUserDataPath = null;

function nowIso() {
  return new Date().toISOString();
}

function ensureMetadata(db) {
  const insert = db.prepare("INSERT OR IGNORE INTO app_metadata (key, value) VALUES (?, ?)");
  insert.run("installation_id", randomUUID());
  insert.run("created_at", nowIso());
  insert.run("schema_version", String(SCHEMA_VERSION));
  db.prepare("UPDATE app_metadata SET value = ?, updated_at = ? WHERE key = ?").run(String(SCHEMA_VERSION), nowIso(), "schema_version");
}

export function getDatabasePath(userDataPath) {
  return path.join(userDataPath, "data", "business.sqlite");
}

export function initializeDatabase({ userDataPath }) {
  if (!userDataPath || typeof userDataPath !== "string") {
    throw new Error("Invalid userDataPath for SQLite initialization.");
  }
  if (database) return database;

  currentUserDataPath = userDataPath;
  databasePath = getDatabasePath(userDataPath);
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });

  database = new DatabaseSync(databasePath, { timeout: 5000 });
  database.exec("PRAGMA foreign_keys = ON");
  database.exec("PRAGMA journal_mode = WAL");
  database.exec("PRAGMA busy_timeout = 5000");
  runMigrations(database);
  ensureMetadata(database);
  return database;
}

export function getDatabaseStatus() {
  if (!database) {
    return { available: false, engine: DATABASE_ENGINE, schemaVersion: 0 };
  }
  const row = database.prepare("SELECT value FROM app_metadata WHERE key = ?").get("schema_version");
  return {
    available: true,
    engine: DATABASE_ENGINE,
    schemaVersion: Number(row?.value ?? SCHEMA_VERSION),
  };
}

export function getOpenDatabasePath() {
  return databasePath;
}

export function getUserDataPath() {
  return currentUserDataPath;
}

export function getDatabase() {
  if (!database) throw new Error("Database has not been initialized.");
  return database;
}

/**
 * Returns a handle that always forwards to the currently open connection.
 * A restore closes and reopens SQLite; long-lived services must not keep the old, closed handle.
 */
export function createLiveDatabaseHandle(resolve = getDatabase) {
  return new Proxy({}, {
    get(_target, property) {
      const current = resolve();
      const value = current[property];
      return typeof value === "function" ? value.bind(current) : value;
    },
  });
}

export function closeDatabase() {
  if (!database) return;
  database.close();
  database = null;
  databasePath = null;
}
