import { booleanToInteger, integerToBoolean, nowIso, optionalString, requireString } from "../valueConverters.mjs";

export const normalizeCuit = (value) => String(value ?? "").replace(/\D/g, "");

export function isValidCuit(value) {
  const cuit = normalizeCuit(value);
  if (!/^\d{11}$/.test(cuit)) return false;
  const weights = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const sum = weights.reduce((total, weight, index) => total + Number(cuit[index]) * weight, 0);
  const mod = 11 - (sum % 11);
  const digit = mod === 11 ? 0 : mod === 10 ? 9 : mod;
  return digit === Number(cuit[10]);
}

function normalizeText(value) {
  return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

function rowToSupplier(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    legalName: row.legal_name ?? "",
    cuit: row.cuit ?? "",
    phone: row.phone ?? "",
    email: row.email ?? "",
    address: row.address ?? "",
    contactName: row.contact_name ?? "",
    notes: row.notes ?? "",
    active: integerToBoolean(row.active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function validateSupplier(supplier) {
  const name = String(supplier.name ?? "").trim();
  if (!name) throw new Error("Ingresá el nombre del proveedor.");
  const cuit = normalizeCuit(supplier.cuit);
  const email = String(supplier.email ?? "").trim();
  if (cuit && !isValidCuit(cuit)) throw new Error("El CUIT del proveedor no es válido.");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("El email del proveedor no es válido.");
  return { name, cuit, email };
}

export function createSupplierRepository(database) {
  const getById = database.prepare("SELECT * FROM suppliers WHERE id = ?");
  return {
    list({ includeInactive = false, search = "" } = {}) {
      const clean = normalizeText(search);
      const digits = normalizeCuit(search);
      const rows = includeInactive
        ? database.prepare("SELECT * FROM suppliers ORDER BY name LIMIT 500").all()
        : database.prepare("SELECT * FROM suppliers WHERE active = 1 ORDER BY name LIMIT 500").all();
      return rows
        .map(rowToSupplier)
        .filter((supplier) => {
          if (!clean && !digits) return true;
          const text = normalizeText(`${supplier.name} ${supplier.legalName} ${supplier.cuit} ${supplier.phone} ${supplier.contactName}`);
          return text.includes(clean) || (digits && normalizeCuit(supplier.cuit).includes(digits));
        });
    },
    count() {
      return database.prepare("SELECT COUNT(*) AS count FROM suppliers").get().count;
    },
    get(id) {
      return rowToSupplier(getById.get(requireString(id, "supplier.id")));
    },
    getRow(id) {
      return getById.get(requireString(id, "supplier.id")) ?? null;
    },
    save(supplier) {
      const { name, cuit, email } = validateSupplier(supplier);
      const at = nowIso();
      const id = optionalString(supplier.id) ?? `supplier-${Date.now()}`;
      database.prepare(`
        INSERT INTO suppliers (id, name, legal_name, cuit, phone, email, address, contact_name, notes, active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          legal_name = excluded.legal_name,
          cuit = excluded.cuit,
          phone = excluded.phone,
          email = excluded.email,
          address = excluded.address,
          contact_name = excluded.contact_name,
          notes = excluded.notes,
          active = excluded.active,
          updated_at = excluded.updated_at
      `).run(
        id,
        name,
        optionalString(supplier.legalName),
        cuit || null,
        optionalString(supplier.phone),
        email || null,
        optionalString(supplier.address),
        optionalString(supplier.contactName),
        optionalString(supplier.notes),
        booleanToInteger(supplier.active !== false),
        supplier.createdAt ?? at,
        at,
      );
      return this.get(id);
    },
    setActive(id, active) {
      const supplierId = requireString(id, "supplier.id");
      if (!getById.get(supplierId)) throw new Error("El proveedor seleccionado ya no existe.");
      database.prepare("UPDATE suppliers SET active = ?, updated_at = ? WHERE id = ?").run(booleanToInteger(Boolean(active)), nowIso(), supplierId);
      return this.get(supplierId);
    },
    remove(id) {
      const supplierId = requireString(id, "supplier.id");
      if (!getById.get(supplierId)) throw new Error("El proveedor seleccionado ya no existe.");
      const used = database.prepare("SELECT COUNT(*) AS count FROM purchases WHERE supplier_id = ?").get(supplierId).count;
      if (used > 0) throw new Error("El proveedor tiene compras asociadas y no se puede eliminar.");
      database.prepare("DELETE FROM suppliers WHERE id = ?").run(supplierId);
      return { deleted: true };
    },
    history(id) {
      const supplierId = requireString(id, "supplier.id");
      const rows = database.prepare("SELECT id, supplier_name_snapshot, supplier, total_cents, created_at, confirmed_at, status FROM purchases WHERE supplier_id = ? ORDER BY COALESCE(confirmed_at, created_at) DESC LIMIT 20").all(supplierId);
      const summary = database.prepare("SELECT COUNT(*) AS count, MAX(COALESCE(confirmed_at, created_at)) AS lastPurchaseAt, SUM(total_cents) AS totalCents FROM purchases WHERE supplier_id = ?").get(supplierId);
      return { purchases: rows, count: summary.count, lastPurchaseAt: summary.lastPurchaseAt, totalCents: summary.totalCents ?? 0 };
    },
  };
}
