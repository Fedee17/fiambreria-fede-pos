import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { closeDatabase, initializeDatabase } from "../electron/database/database.mjs";
import { SCHEMA_VERSION } from "../electron/database/migrations.mjs";

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pos-electron-sqlite-"));

try {
  const db = initializeDatabase({ userDataPath: tempRoot });
  const status = db.prepare("SELECT value FROM app_metadata WHERE key = ?").get("schema_version");
  assert.equal(Number(status.value), SCHEMA_VERSION);

  db.prepare("INSERT INTO app_metadata (key, value) VALUES (?, ?)").run("smoke_test", "ok");
  const readBack = db.prepare("SELECT value FROM app_metadata WHERE key = ?").get("smoke_test");
  assert.equal(readBack.value, "ok");
  const firstMigrationCount = db.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get().count;
  closeDatabase();

  const reopened = initializeDatabase({ userDataPath: tempRoot });
  const secondMigrationCount = reopened.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get().count;
  assert.equal(secondMigrationCount, firstMigrationCount);
  closeDatabase();
} finally {
  closeDatabase();
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
