import { nowIso, optionalString, requireString } from "../valueConverters.mjs";

export function createFiscalRepository(database) {
  return {
    createDocument(document) {
      const at = nowIso();
      const id = optionalString(document.id) ?? `fiscal-${Date.now()}`;
      database.prepare(`
        INSERT INTO fiscal_documents (
          id, sale_id, status, document_type, document_number, point_of_sale, cae, cae_expires_at,
          request_payload, response_payload, error_message, observations, attempts_count, next_retry_at,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        requireString(document.saleId, "fiscal.saleId"),
        document.status ?? "pending",
        optionalString(document.documentType),
        optionalString(document.documentNumber),
        optionalString(document.pointOfSale),
        optionalString(document.cae),
        optionalString(document.caeExpiresAt),
        document.requestPayload ? JSON.stringify(document.requestPayload) : null,
        document.responsePayload ? JSON.stringify(document.responsePayload) : null,
        optionalString(document.errorMessage),
        optionalString(document.observations),
        document.attemptsCount ?? 0,
        optionalString(document.nextRetryAt),
        at,
        at,
      );
      return this.getDocument(id);
    },
    getDocument(id) {
      return database.prepare("SELECT * FROM fiscal_documents WHERE id = ?").get(requireString(id, "fiscal.id")) ?? null;
    },
    enqueueOutbox(entry) {
      const at = nowIso();
      const id = optionalString(entry.id) ?? `outbox-${Date.now()}`;
      database.prepare(`
        INSERT INTO fiscal_outbox (id, fiscal_document_id, sale_id, status, payload, attempts_count, next_retry_at, locked_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        optionalString(entry.fiscalDocumentId),
        optionalString(entry.saleId),
        entry.status ?? "pending",
        entry.payload ? JSON.stringify(entry.payload) : null,
        entry.attemptsCount ?? 0,
        optionalString(entry.nextRetryAt),
        null,
        at,
        at,
      );
      return database.prepare("SELECT * FROM fiscal_outbox WHERE id = ?").get(id);
    },
  };
}
