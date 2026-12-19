import { randomUUID } from "node:crypto";
import { buildPreview, text } from "./validation.mjs";
import { createRepositories } from "../database/repositories/index.mjs";
import { createSaleService } from "../services/saleService.mjs";

const now = () => new Date().toISOString();
const localDate = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Argentina/Buenos_Aires" }).format(new Date()).replaceAll("-","");
export function createFiscalCheckoutService(db, { config = {}, adapter = null, printer = null, temporaryTestMode = false } = {}) {
  // This base is deliberately not released for production. A config file cannot bypass acceptance testing.
  const productionReleased = false;
  const running = new Set();
  const getRow = (id) => {
    const row = db.prepare("SELECT * FROM fiscal_checkouts WHERE id = ?").get(text(id,100));
    if (!row) throw new Error("No existe ese comprobante.");
    return row;
  };
  const event = (id, name) => db.prepare("INSERT INTO fiscal_checkout_events(checkout_id,event,created_at) VALUES(?,?,?)").run(id,name,now());
  const state = (id,status) => {
    const result = db.prepare("UPDATE fiscal_checkouts SET status=?,updated_at=? WHERE id=? AND status NOT IN ('authorized','rejected')")
      .run(status,now(),id);
    if (result.changes) event(id,status);
  };
  const publicRow = (row) => ({ id: row.id, checkoutId: row.checkout_key, environment: row.environment,
    status: row.status, number: row.document_number, invoiceType: row.document_type === 1 ? "A" : "B",
    pointOfSale: row.point_of_sale, authorization: row.authorization ? JSON.parse(row.authorization) : null,
    commercialCommitted: row.commercial_committed === 1, printStatus: row.print_status, printAttempts: row.print_attempts,
    snapshot: JSON.parse(row.snapshot) });
  const runtimeBlockers = () => [
    ...(!adapter ? ["Falta configurar y verificar el transporte SOAP y la autenticación WSAA de homologación."] : []),
    ...(config.environment === "production" && !productionReleased ? ["Producción bloqueada: falta aprobar homologación e impresión física en el negocio."] : []),
    ...(temporaryTestMode ? ["Modo temporal: emisión e impresión externas deshabilitadas."] : []),
  ];
  const assertRuntime = () => {
    if (runtimeBlockers().length || adapter.environment !== config.environment) throw new Error("Emisión pendiente de configuración y verificación.");
  };
  const assertScope = (row) => {
    if (row.environment !== config.environment || row.issuer_cuit !== config.issuer?.cuit || row.point_of_sale !== config.pointOfSale) throw new Error("El comprobante pertenece a otra configuración fiscal.");
  };
  const requestFor = (row) => ({ snapshot: JSON.parse(row.snapshot), number: row.document_number, type: row.document_type, date: row.document_date });
  function finishCommercial(id) {
    const row = getRow(id);
    if (row.status !== "authorized" || !row.authorization) throw new Error("ARCA todavía no confirmó la autorización.");
    if (row.commercial_committed) return;
    const s = JSON.parse(row.snapshot);
    const repositories = createRepositories(db);
    const service = createSaleService(db, repositories);
    // The existing commercial transaction atomically persists payment, items and stock.
    // If the process stops before the flag below, its deterministic idempotency key makes recovery safe.
    service.finalizeCommercialSale({
      id: "fiscal-sale-" + id, idempotencyKey: "fiscal-" + id,
      ownerName: s.owner, visibleNumber: s.visibleNumber, reference: s.reference,
      finalizationPath: "ARCA", fiscalStatus: "authorized",
      items: s.items.map((item) => ({ productId: item.productId, quantity: item.quantityMilli / 1000, unitPrice: item.unitPriceCents / 100, total: item.totalCents / 100 })),
      subtotal: s.payment.subtotalCents / 100, discount: s.payment.discountCents / 100, surcharge: s.payment.surchargeCents / 100, total: s.payment.totalCents / 100,
      payments: s.payment.payments.map((p) => ({ method: p.method, amount: p.payableAmountCents / 100, discount: Math.max(0,-p.adjustmentCents) / 100, surcharge: Math.max(0,p.adjustmentCents) / 100 })),
    });
    db.prepare("UPDATE fiscal_checkouts SET commercial_committed=1,updated_at=? WHERE id=?").run(now(),id);
    event(id,"commercial_committed");
  }
  function accept(id, result) {
    const row = getRow(id);
    const s = JSON.parse(row.snapshot);
    if (result?.status === "rejected") { state(id,"rejected"); return; }
    const valid = result?.status === "authorized" && /^\d{14}$/.test(result.cae) && /^\d{8}$/.test(result.expiresAt) &&
      result.number === row.document_number && result.type === row.document_type && result.pointOfSale === row.point_of_sale &&
      result.totalCents === s.payment.totalCents && result.receiverDoc === s.receiver.docNumber && result.date === row.document_date;
    if (!valid) { state(id,"uncertain"); return; }
    // Store only a defined whitelist, never a raw SOAP response or authentication token.
    const authorization = { cae: result.cae, expiresAt: result.expiresAt, number: result.number, type: result.type,
      pointOfSale: result.pointOfSale, date: result.date, totalCents: result.totalCents, receiverDoc: result.receiverDoc };
    const accepted = db.prepare("UPDATE fiscal_checkouts SET status='authorized',authorization=?,updated_at=? WHERE id=? AND status IN ('sending','uncertain')")
      .run(JSON.stringify(authorization),now(),id);
    if (!accepted.changes) return;
    event(id,"authorized");
    finishCommercial(id);
  }
  async function exclusive(id, work) {
    if (running.has(id)) throw new Error("El comprobante se está procesando.");
    running.add(id);
    try { return await work(); } finally { running.delete(id); }
  }
  const service = {
    configuration() {
      return { environment: config.environment ?? "unconfigured", service: config.service ?? null,
        productionEnabled: false, blockers: runtimeBlockers(), receiverConditions: config.receiverConditions ?? {} };
    },
    preview(input) {
      const preview = buildPreview(db,input,config);
      preview.blockers.push(...runtimeBlockers());
      return { ...preview, canAuthorize: preview.blockers.length === 0 };
    },
    prepare(input) {
      const p = service.preview(input);
      if (!p.canAuthorize) return { ready: false, preview: p };
      const existing = db.prepare("SELECT * FROM fiscal_checkouts WHERE checkout_key=?").get(p.snapshot.checkoutId);
      if (existing) {
        if (existing.snapshot_hash !== p.hash) throw new Error("Esta venta ya tiene un intento fiscal con otros datos. Recuperá el comprobante original.");
        return { ready: true, document: publicRow(existing) };
      }
      const id = randomUUID();
      const s = p.snapshot;
      db.prepare("INSERT INTO fiscal_checkouts(id,checkout_key,environment,issuer_cuit,point_of_sale,document_type,status,snapshot,snapshot_hash,created_at,updated_at) VALUES(?,?,?,?,?,?,'prepared',?,?,?,?)")
        .run(id,s.checkoutId,s.environment,s.issuer.cuit,s.pointOfSale,s.invoiceType === "A" ? 1 : 6,JSON.stringify(s),p.hash,now(),now());
      event(id,"prepared");
      return { ready: true, document: publicRow(getRow(id)) };
    },
    get(id) { return publicRow(getRow(id)); },
    list() { return db.prepare("SELECT * FROM fiscal_checkouts ORDER BY created_at DESC LIMIT 200").all().map(publicRow); },
    async authorize(id) {
      return exclusive(id, async () => {
        assertRuntime();
        let row = getRow(id); assertScope(row);
        if (row.status === "authorized") { finishCommercial(id); return publicRow(getRow(id)); }
        if (row.status !== "prepared") return publicRow(row); // Recovery has its own endpoint; never implicitly resend.
        // Durable sequence lock, shared by all connections and retained on process crash.
        const claimed = db.prepare("UPDATE fiscal_checkouts SET status='allocating',updated_at=? WHERE id=? AND status='prepared'").run(now(),id);
        if (!claimed.changes) return publicRow(getRow(id));
        event(id,"allocating");
        try {
          const last = await adapter.lastNumber({ pointOfSale: row.point_of_sale, type: row.document_type });
          if (!Number.isSafeInteger(last) || last < 0 || last >= 99999999) throw new Error("Numeración inválida.");
          db.prepare("UPDATE fiscal_checkouts SET document_number=?,document_date=?,status='sending',updated_at=? WHERE id=?")
            .run(last + 1,localDate(),now(),id);
          event(id,"sending");
          row = getRow(id);
          const result = await adapter.authorize(requestFor(row));
          accept(id,result);
        } catch {
          // Includes timeouts and malformed responses. Keep immutable number and request.
          if (getRow(id).status !== "authorized") state(id,"uncertain");
        }
        return publicRow(getRow(id));
      });
    },
    async recover(id) {
      return exclusive(id, async () => {
        const row = getRow(id); assertScope(row);
        if (row.status === "authorized") { finishCommercial(id); return publicRow(getRow(id)); }
        assertRuntime();
        if (row.document_number == null) {
          // Only allocating can be reset: no request number was durably reserved, so no send occurred.
          if (["allocating","uncertain"].includes(row.status)) state(id,"prepared");
        } else if (["sending","uncertain"].includes(row.status)) {
          try { accept(id,await adapter.consult(requestFor(row))); }
          catch { if (getRow(id).status !== "authorized") state(id,"uncertain"); }
        }
        return publicRow(getRow(id));
      });
    },
    async print(id) {
      return exclusive(id, async () => {
        const row = getRow(id); assertScope(row);
        if (temporaryTestMode || !printer) throw new Error("Impresora pendiente de configuración y verificación.");
        if (row.status !== "authorized" || !row.authorization) throw new Error("Solo se imprime un comprobante autorizado.");
        // This method never calls the authorizer, including a retry after an uncertain spooler result.
        db.prepare("UPDATE fiscal_checkouts SET print_status='printing',print_attempts=print_attempts+1,updated_at=? WHERE id=?").run(now(),id);
        event(id,"print_requested");
        try {
          await printer.print({ snapshot: JSON.parse(row.snapshot), authorization: JSON.parse(row.authorization), reprint: row.print_attempts > 0 });
          db.prepare("UPDATE fiscal_checkouts SET print_status='spooled',updated_at=? WHERE id=?").run(now(),id);
          event(id,"print_spooled");
        } catch {
          db.prepare("UPDATE fiscal_checkouts SET print_status='uncertain',updated_at=? WHERE id=?").run(now(),id);
          event(id,"print_uncertain");
        }
        return publicRow(getRow(id));
      });
    },
  };
  return service;
}

