import { nowIso, optionalString, requireString } from "../valueConverters.mjs";

export function createOwnerRepository(database) {
  return {
    ensureByName(name) {
      const cleanName = requireString(name, "owner.name");
      const existing = database.prepare("SELECT * FROM owners WHERE name = ?").get(cleanName);
      if (existing) return existing;
      const at = nowIso();
      const slug = cleanName.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const id = `owner-${slug || Date.now()}`;
      database.prepare("INSERT INTO owners (id, name, active, created_at, updated_at) VALUES (?, ?, 1, ?, ?)").run(id, cleanName, at, at);
      return database.prepare("SELECT * FROM owners WHERE id = ?").get(id);
    },
    list({ includeInactive = false } = {}) {
      return includeInactive
        ? database.prepare("SELECT * FROM owners ORDER BY name").all()
        : database.prepare("SELECT * FROM owners WHERE active = 1 ORDER BY name").all();
    },
    get(id) {
      return database.prepare("SELECT * FROM owners WHERE id = ?").get(requireString(id, "owner.id")) ?? null;
    },
    save(owner) {
      const at = nowIso();
      const id = optionalString(owner.id) ?? `owner-${Date.now()}`;
      database.prepare(`
        INSERT INTO owners (id, name, active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          active = excluded.active,
          updated_at = excluded.updated_at
      `).run(id, requireString(owner.name, "owner.name"), owner.active === false ? 0 : 1, owner.createdAt ?? at, at);
      return this.get(id);
    },
  };
}
