export const SCHEMA_VERSION = 6;

const migrations = [
  {
    version: 1,
    name: "create_app_metadata",
    up(database) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS app_metadata (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
      `);
    },
  },
  {
    version: 2,
    name: "create_commercial_schema",
    up(database) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS owners (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS products (
          id TEXT PRIMARY KEY,
          internal_code TEXT NOT NULL UNIQUE,
          barcode TEXT,
          name TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'Sin clasificar',
          unit_type TEXT NOT NULL CHECK (unit_type IN ('unit', 'kg', 'variable')),
          sale_price_cents INTEGER,
          imported_cost_micros INTEGER NOT NULL DEFAULT 0,
          average_cost_micros INTEGER NOT NULL DEFAULT 0,
          stock_quantity_milli INTEGER,
          imported_stock_quantity_milli INTEGER,
          stock_min_quantity_milli INTEGER,
          controls_stock INTEGER NOT NULL CHECK (controls_stock IN (0, 1)),
          is_generic INTEGER NOT NULL DEFAULT 0 CHECK (is_generic IN (0, 1)),
          active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
          cost_pending_review INTEGER NOT NULL DEFAULT 0 CHECK (cost_pending_review IN (0, 1)),
          source_row INTEGER,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          CHECK (sale_price_cents IS NULL OR sale_price_cents >= 0),
          CHECK (imported_cost_micros >= 0),
          CHECK (average_cost_micros >= 0),
          CHECK (stock_min_quantity_milli IS NULL OR stock_min_quantity_milli >= 0)
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_products_barcode_unique
          ON products(barcode)
          WHERE barcode IS NOT NULL AND barcode <> '';

        CREATE TABLE IF NOT EXISTS sales (
          id TEXT PRIMARY KEY,
          visible_number TEXT,
          reference TEXT,
          owner_id TEXT NOT NULL REFERENCES owners(id),
          owner_name_snapshot TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('open', 'finalized', 'cancelled')),
          finalization_path TEXT,
          subtotal_cents INTEGER NOT NULL DEFAULT 0,
          discount_cents INTEGER NOT NULL DEFAULT 0,
          surcharge_cents INTEGER NOT NULL DEFAULT 0,
          total_cents INTEGER NOT NULL DEFAULT 0,
          opened_at TEXT NOT NULL,
          charged_at TEXT,
          idempotency_key TEXT UNIQUE,
          fiscal_status TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          CHECK (subtotal_cents >= 0),
          CHECK (discount_cents >= 0),
          CHECK (surcharge_cents >= 0),
          CHECK (total_cents >= 0)
        );

        CREATE TABLE IF NOT EXISTS sale_items (
          id TEXT PRIMARY KEY,
          sale_id TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
          line_index INTEGER NOT NULL,
          product_id TEXT REFERENCES products(id),
          product_internal_code_snapshot TEXT NOT NULL,
          product_barcode_snapshot TEXT,
          product_name_snapshot TEXT NOT NULL,
          unit_type TEXT NOT NULL CHECK (unit_type IN ('unit', 'kg', 'variable')),
          quantity_milli INTEGER NOT NULL,
          unit_price_cents INTEGER NOT NULL,
          average_cost_micros INTEGER NOT NULL DEFAULT 0,
          subtotal_cents INTEGER NOT NULL,
          discount_cents INTEGER NOT NULL DEFAULT 0,
          total_cents INTEGER NOT NULL,
          CHECK (quantity_milli > 0),
          CHECK (unit_price_cents >= 0),
          CHECK (average_cost_micros >= 0),
          CHECK (subtotal_cents >= 0),
          CHECK (discount_cents >= 0),
          CHECK (total_cents >= 0),
          UNIQUE (sale_id, line_index)
        );

        CREATE TABLE IF NOT EXISTS sale_payments (
          id TEXT PRIMARY KEY,
          sale_id TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
          method TEXT NOT NULL CHECK (method IN ('cash', 'transfer', 'debit', 'credit', 'qr')),
          amount_cents INTEGER NOT NULL,
          discount_cents INTEGER NOT NULL DEFAULT 0,
          surcharge_cents INTEGER NOT NULL DEFAULT 0,
          reference TEXT,
          created_at TEXT NOT NULL,
          CHECK (amount_cents >= 0),
          CHECK (discount_cents >= 0),
          CHECK (surcharge_cents >= 0)
        );

        CREATE TABLE IF NOT EXISTS purchases (
          id TEXT PRIMARY KEY,
          supplier TEXT NOT NULL,
          document_type TEXT,
          point TEXT,
          number TEXT,
          reference TEXT,
          owner_id TEXT REFERENCES owners(id),
          owner_name_snapshot TEXT,
          status TEXT NOT NULL CHECK (status IN ('draft', 'confirmed', 'cancelled')),
          total_cents INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          confirmed_at TEXT,
          updated_at TEXT NOT NULL,
          CHECK (total_cents >= 0)
        );

        CREATE TABLE IF NOT EXISTS purchase_items (
          id TEXT PRIMARY KEY,
          purchase_id TEXT NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
          product_id TEXT NOT NULL REFERENCES products(id),
          product_internal_code_snapshot TEXT NOT NULL,
          product_name_snapshot TEXT NOT NULL,
          unit_type TEXT NOT NULL CHECK (unit_type IN ('unit', 'kg', 'variable')),
          quantity_milli INTEGER NOT NULL,
          unit_cost_micros INTEGER NOT NULL,
          discount_cents INTEGER NOT NULL DEFAULT 0,
          note TEXT,
          subtotal_cents INTEGER NOT NULL,
          stock_movement_id TEXT,
          CHECK (quantity_milli > 0),
          CHECK (unit_cost_micros >= 0),
          CHECK (discount_cents >= 0),
          CHECK (subtotal_cents >= 0)
        );

        CREATE TABLE IF NOT EXISTS stock_movements (
          id TEXT PRIMARY KEY,
          product_id TEXT NOT NULL REFERENCES products(id),
          product_internal_code_snapshot TEXT NOT NULL,
          product_name_snapshot TEXT NOT NULL,
          type TEXT NOT NULL,
          quantity_milli INTEGER NOT NULL,
          stock_before_milli INTEGER,
          stock_after_milli INTEGER,
          reason TEXT,
          origin TEXT NOT NULL CHECK (origin IN ('sale', 'purchase', 'adjustment', 'manual', 'import')),
          source_document_id TEXT,
          owner_id TEXT REFERENCES owners(id),
          owner_name_snapshot TEXT,
          average_cost_micros INTEGER NOT NULL DEFAULT 0,
          unit_cost_micros INTEGER,
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_stock_movements_product ON stock_movements(product_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_stock_movements_source ON stock_movements(origin, source_document_id);

        CREATE TABLE IF NOT EXISTS fiscal_documents (
          id TEXT PRIMARY KEY,
          sale_id TEXT NOT NULL REFERENCES sales(id),
          status TEXT NOT NULL CHECK (status IN ('pending', 'authorized', 'rejected', 'cancelled', 'error')),
          document_type TEXT,
          document_number TEXT,
          point_of_sale TEXT,
          cae TEXT,
          cae_expires_at TEXT,
          request_payload TEXT,
          response_payload TEXT,
          error_message TEXT,
          observations TEXT,
          attempts_count INTEGER NOT NULL DEFAULT 0 CHECK (attempts_count >= 0),
          next_retry_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS fiscal_attempts (
          id TEXT PRIMARY KEY,
          fiscal_document_id TEXT NOT NULL REFERENCES fiscal_documents(id) ON DELETE CASCADE,
          status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'failed', 'succeeded')),
          request_payload TEXT,
          response_payload TEXT,
          error_message TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS fiscal_outbox (
          id TEXT PRIMARY KEY,
          fiscal_document_id TEXT REFERENCES fiscal_documents(id) ON DELETE CASCADE,
          sale_id TEXT REFERENCES sales(id),
          status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'done', 'failed', 'cancelled')),
          payload TEXT,
          attempts_count INTEGER NOT NULL DEFAULT 0 CHECK (attempts_count >= 0),
          next_retry_at TEXT,
          locked_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 3,
    name: "create_suppliers",
    up(database) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS suppliers (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          legal_name TEXT,
          cuit TEXT,
          phone TEXT,
          email TEXT,
          address TEXT,
          contact_name TEXT,
          notes TEXT,
          active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          CHECK (cuit IS NULL OR cuit = '' OR length(cuit) = 11)
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_suppliers_cuit_unique
          ON suppliers(cuit)
          WHERE cuit IS NOT NULL AND cuit <> '';
      `);

      const purchaseColumns = new Set(database.prepare("PRAGMA table_info(purchases)").all().map((column) => column.name));
      if (!purchaseColumns.has("supplier_id")) {
        database.exec("ALTER TABLE purchases ADD COLUMN supplier_id TEXT REFERENCES suppliers(id)");
      }
      if (!purchaseColumns.has("supplier_name_snapshot")) {
        database.exec("ALTER TABLE purchases ADD COLUMN supplier_name_snapshot TEXT");
      }
    },
  },
  {
    version: 4,
    name: "operational_purchases",
    up(database) {
      const purchaseColumns = new Set(database.prepare("PRAGMA table_info(purchases)").all().map((column) => column.name));
      const addPurchaseColumn = (name, definition) => {
        if (!purchaseColumns.has(name)) database.exec(`ALTER TABLE purchases ADD COLUMN ${name} ${definition}`);
      };
      addPurchaseColumn("idempotency_key", "TEXT");
      addPurchaseColumn("document_date", "TEXT");
      addPurchaseColumn("document_type_code", "TEXT");
      addPurchaseColumn("document_type_label", "TEXT");
      addPurchaseColumn("point_of_sale_normalized", "TEXT");
      addPurchaseColumn("document_number_normalized", "TEXT");
      addPurchaseColumn("external_reference", "TEXT");
      addPurchaseColumn("other_description", "TEXT");

      const itemColumns = new Set(database.prepare("PRAGMA table_info(purchase_items)").all().map((column) => column.name));
      const addItemColumn = (name, definition) => {
        if (!itemColumns.has(name)) database.exec(`ALTER TABLE purchase_items ADD COLUMN ${name} ${definition}`);
      };
      addItemColumn("average_cost_before_micros", "INTEGER");
      addItemColumn("average_cost_after_micros", "INTEGER");
      addItemColumn("stock_before_milli", "INTEGER");
      addItemColumn("stock_after_milli", "INTEGER");

      const movementColumns = new Set(database.prepare("PRAGMA table_info(stock_movements)").all().map((column) => column.name));
      const addMovementColumn = (name, definition) => {
        if (!movementColumns.has(name)) database.exec(`ALTER TABLE stock_movements ADD COLUMN ${name} ${definition}`);
      };
      addMovementColumn("supplier_id", "TEXT REFERENCES suppliers(id)");
      addMovementColumn("supplier_name_snapshot", "TEXT");
      addMovementColumn("document_snapshot", "TEXT");

      database.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_purchases_idempotency_key
          ON purchases(idempotency_key)
          WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';

        CREATE UNIQUE INDEX IF NOT EXISTS idx_purchases_supplier_document_unique
          ON purchases(
            supplier_id,
            document_type_code,
            COALESCE(point_of_sale_normalized, ''),
            COALESCE(document_number_normalized, ''),
            COALESCE(external_reference, '')
          )
          WHERE status = 'confirmed' AND supplier_id IS NOT NULL AND document_type_code IS NOT NULL;
      `);
    },
  },
  {
    version: 5,
    name: "purchase_price_formation",
    up(database) {
      const productColumns = new Set(database.prepare("PRAGMA table_info(products)").all().map((column) => column.name));
      const addProductColumn = (name, definition) => {
        if (!productColumns.has(name)) database.exec(`ALTER TABLE products ADD COLUMN ${name} ${definition}`);
      };
      addProductColumn("last_purchase_cost_micros", "INTEGER CHECK (last_purchase_cost_micros IS NULL OR last_purchase_cost_micros >= 0)");
      addProductColumn("gain_percent_basis_points", "INTEGER CHECK (gain_percent_basis_points IS NULL OR gain_percent_basis_points >= 0)");
      addProductColumn("price_auto_updated_at", "TEXT");

      const itemColumns = new Set(database.prepare("PRAGMA table_info(purchase_items)").all().map((column) => column.name));
      const addItemColumn = (name, definition) => {
        if (!itemColumns.has(name)) database.exec(`ALTER TABLE purchase_items ADD COLUMN ${name} ${definition}`);
      };
      addItemColumn("effective_total_cents", "INTEGER CHECK (effective_total_cents IS NULL OR effective_total_cents >= 0)");
      addItemColumn("effective_unit_cost_micros", "INTEGER CHECK (effective_unit_cost_micros IS NULL OR effective_unit_cost_micros >= 0)");
      addItemColumn("gain_percent_basis_points", "INTEGER CHECK (gain_percent_basis_points IS NULL OR gain_percent_basis_points >= 0)");
      addItemColumn("sale_price_before_cents", "INTEGER CHECK (sale_price_before_cents IS NULL OR sale_price_before_cents >= 0)");
      addItemColumn("sale_price_after_cents", "INTEGER CHECK (sale_price_after_cents IS NULL OR sale_price_after_cents >= 0)");
      addItemColumn("sale_price_auto_updated", "INTEGER CHECK (sale_price_auto_updated IS NULL OR sale_price_auto_updated IN (0, 1))");
    },
  },
];

migrations.push({
  version: 6,
  name: "durable_fiscal_checkout",
  up(database) {
    database.exec(`
      CREATE TABLE product_fiscal_profiles (
        product_id TEXT PRIMARY KEY REFERENCES products(id),
        treatment TEXT NOT NULL CHECK(treatment IN ('taxed','exempt','non_taxed')),
        vat_id INTEGER,
        rate_basis_points INTEGER,
        price_includes_tax INTEGER NOT NULL CHECK(price_includes_tax IN (0,1)),
        reviewed_at TEXT NOT NULL,
        CHECK(treatment != 'taxed' OR (vat_id IS NOT NULL AND rate_basis_points BETWEEN 0 AND 10000))
      );
      CREATE TABLE fiscal_checkouts (
        id TEXT PRIMARY KEY,
        checkout_key TEXT NOT NULL UNIQUE,
        environment TEXT NOT NULL CHECK(environment IN ('homologation','production')),
        issuer_cuit TEXT NOT NULL,
        point_of_sale INTEGER NOT NULL,
        document_type INTEGER NOT NULL CHECK(document_type IN (1,6)),
        document_number INTEGER,
        document_date TEXT,
        status TEXT NOT NULL CHECK(status IN ('prepared','allocating','sending','uncertain','rejected','authorized')),
        snapshot TEXT NOT NULL,
        snapshot_hash TEXT NOT NULL,
        authorization TEXT,
        commercial_committed INTEGER NOT NULL DEFAULT 0,
        print_status TEXT NOT NULL DEFAULT 'not_requested' CHECK(print_status IN ('not_requested','printing','spooled','failed','uncertain')),
        print_attempts INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(environment,issuer_cuit,point_of_sale,document_type,document_number)
      );
      CREATE UNIQUE INDEX fiscal_one_inflight_per_sequence
        ON fiscal_checkouts(environment,issuer_cuit,point_of_sale,document_type)
        WHERE status IN ('allocating','sending','uncertain');
      CREATE TABLE fiscal_checkout_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        checkout_id TEXT NOT NULL REFERENCES fiscal_checkouts(id),
        event TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  },
});

export function ensureMigrationTable(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

export function getAppliedMigrations(database) {
  return new Set(database.prepare("SELECT version FROM schema_migrations").all().map((row) => row.version));
}

export function runMigrations(database) {
  ensureMigrationTable(database);
  const applied = getAppliedMigrations(database);
  for (const migration of migrations) {
    if (applied.has(migration.version)) continue;
    database.exec("BEGIN IMMEDIATE");
    try {
      migration.up(database);
      database
        .prepare("INSERT INTO schema_migrations (version, name) VALUES (?, ?)")
        .run(migration.version, migration.name);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }
}
