import React, { useEffect, useState } from "react";

const money = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS" });
const labels = { prepared: "Preparado, todavía sin emitir", allocating: "Reservando numeración", sending: "Esperando respuesta de ARCA", uncertain: "Resultado incierto: consultar antes de continuar", rejected: "Rechazado por ARCA. Requiere revisión", authorized: "Autorizado por ARCA" };
async function invoke(method, value) {
  const api = window.desktopAPI?.fiscal;
  if (!api) throw new Error("La autorización fiscal requiere la aplicación Electron configurada.");
  const result = value === undefined ? await api[method]() : await api[method](value);
  if (!result?.ok) throw new Error(result?.error ?? "No se pudo completar la operación fiscal.");
  return result.value;
}
export default function FiscalInvoiceModal({ sale, payment, checkoutId, onBack, onCompleted }) {
  const [invoiceType,setType] = useState("");
  const [receiver,setReceiver] = useState({ name: "", address: "", docType: "", docNumber: "", vatConditionId: "" });
  const [config,setConfig] = useState(null);
  const [preview,setPreview] = useState(null);
  const [document,setDocument] = useState(null);
  const [history,setHistory] = useState([]);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  useEffect(() => {
    let live = true;
    Promise.all([invoke("configuration"),invoke("list")]).then(([c,h]) => {
      if (live) { setConfig(c); setHistory(h); }
    }).catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  },[]);
  const input = { checkoutId, invoiceType, receiver, sale, payment };
  const run = async (work) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await work(); } catch(e) { setError(e.message); } finally { setBusy(false); }
  };
  const change = (key,value) => { setReceiver((r) => ({ ...r,[key]:value })); setPreview(null); };
  const authorize = () => run(async () => {
    const prepared = await invoke("prepare",input);
    if (!prepared.ready) { setPreview(prepared.preview); return; }
    setDocument(prepared.document); // Durable ID is known even when the following IPC response is lost.
    const result = await invoke("authorize",prepared.document.id);
    setDocument(result);
    if (result.status === "authorized") {
      try { setDocument(await invoke("print",result.id)); }
      catch(e) { setError("Factura autorizada. " + e.message + " Podés reimprimir el mismo comprobante."); }
    }
  });
  const snapshot = document?.snapshot ?? preview?.snapshot;
  const locked = busy || Boolean(document);
  const canExit = !busy && (!document || (document.status === "authorized" && document.commercialCommitted));
  return <div className="modal-backdrop">
    <section className="fiscal-modal fiscal-invoice-modal" role="dialog" aria-modal="true" aria-labelledby="invoice-title">
      <h2 id="invoice-title">Factura electrónica A o B</h2>
      <p className="temporary-fiscal-note">Pendiente de configuración para producción. La Hasar P-HAS-181 imprime el comprobante una vez autorizado por ARCA.</p>
      <p>Entorno: <strong>{config?.environment === "homologation" ? "Homologación — sin validez fiscal" : config?.environment === "production" ? "Producción bloqueada" : "Sin configurar"}</strong></p>
      {!document && <>
        <label>Tipo de comprobante
          <select aria-label="Tipo de comprobante" value={invoiceType} disabled={locked} onChange={(e) => { setType(e.target.value); setPreview(null); setReceiver((r) => ({...r,vatConditionId:""})); }}>
            <option value="">Elegí A o B</option><option value="A">Factura A</option><option value="B">Factura B</option>
          </select>
        </label>
        <div className="fiscal-receiver-grid">
          <label>Nombre o razón social<input value={receiver.name} disabled={locked} maxLength={180} onChange={(e) => change("name",e.target.value)} /></label>
          <label>Domicilio<input value={receiver.address} disabled={locked} maxLength={240} onChange={(e) => change("address",e.target.value)} /></label>
          <label>Documento<select value={receiver.docType} disabled={locked} onChange={(e) => change("docType",e.target.value)}><option value="">Elegí documento</option><option value="80">CUIT</option><option value="96">DNI</option></select></label>
          <label>Número sin separadores<input inputMode="numeric" value={receiver.docNumber} disabled={locked} maxLength={11} onChange={(e) => change("docNumber",e.target.value)} /></label>
          <label>Condición frente al IVA<select value={receiver.vatConditionId} disabled={locked} onChange={(e) => change("vatConditionId",e.target.value)}>
            <option value="">Seleccionar condición validada</option>
            {(config?.receiverConditions?.[invoiceType] ?? []).map((c) => <option key={c.id} value={c.id}>{c.description}</option>)}
          </select></label>
        </div>
        <p>Las condiciones disponibles deben cargarse desde ARCA y validarse para el tipo elegido. No se asigna consumidor final automáticamente.</p>
        <button type="button" disabled={busy || !invoiceType} onClick={() => run(async () => setPreview(await invoke("preview",input)))}>Validar y ver vista previa</button>
      </>}
      {snapshot ? <div className="fiscal-preview">
        <h3>Vista previa · Factura {snapshot.invoiceType}</h3>
        <p>Receptor: {snapshot.receiver.name || "Pendiente"} · {snapshot.receiver.docNumber || "Documento pendiente"}</p>
        <p>{snapshot.receiver.address || "Domicilio pendiente"} · Condición IVA: {snapshot.receiver.vatConditionId ?? "Pendiente"}</p>
        <p>Emisor: {snapshot.issuer?.name ?? "Pendiente"} · Punto de venta: {snapshot.pointOfSale ?? "Pendiente"}</p>
        <ul>{snapshot.items.map((item,i) => <li key={i}>{item.name} · {item.quantityMilli / 1000} × {money.format(item.unitPriceCents / 100)} = {money.format(item.totalCents / 100)} · {item.profile ? item.profile.treatment : "IVA pendiente"}</li>)}</ul>
        <p>Subtotal: {money.format(snapshot.payment.subtotalCents / 100)} · Descuento: {money.format(snapshot.payment.discountCents / 100)} · Recargo: {money.format(snapshot.payment.surchargeCents / 100)}</p>
        <strong>Total: {money.format(snapshot.payment.totalCents / 100)}</strong>
        {preview?.blockers.length ? <p>Desglose fiscal pendiente de validación; no es un comprobante autorizado.</p> :
          <p>Neto: {money.format(snapshot.tax.netCents / 100)} · IVA: {money.format(snapshot.tax.vatCents / 100)} · Exento: {money.format(snapshot.tax.exemptCents / 100)} · No gravado: {money.format(snapshot.tax.nonTaxedCents / 100)}</p>}
      </div> : <p>Total calculado: <strong>{money.format(payment.totalToCharge)}</strong></p>}
      {preview?.blockers.length > 0 && <div role="status"><h3>Falta completar</h3><ul>{preview.blockers.map((b) => <li key={b}>{b}</li>)}</ul></div>}
      {document && <div role="status">
        <h3>{labels[document.status]}</h3>
        <p>Identificador: {document.id}</p>
        {document.authorization && <p>CAE: {document.authorization.cae} · Vencimiento: {document.authorization.expiresAt} · Comprobante: {document.pointOfSale}-{document.number}</p>}
        <p>Impresión: {document.printStatus === "spooled" ? "Enviado a la cola. Verificá la salida en papel." : document.printStatus === "not_requested" ? "Pendiente" : "Salida no confirmada. Revisá la impresora antes de reimprimir."}</p>
        {document.status !== "rejected" && <button type="button" disabled={busy} onClick={() => run(async () => setDocument(await invoke("recover",document.id)))}>Consultar / recuperar estado</button>}
        {document.status === "prepared" && <button type="button" disabled={busy} onClick={() => run(async () => setDocument(await invoke("authorize",document.id)))}>Solicitar autorización del intento preparado</button>}
        {document.status === "authorized" && <button type="button" disabled={busy} onClick={() => run(async () => setDocument(await invoke("print",document.id)))}>Reimprimir el mismo comprobante</button>}
        <p>{document.commercialCommitted ? "Venta y stock registrados." : "La venta todavía no fue cerrada como facturada."}</p>
      </div>}
      {error && <p role="alert" className="allocation-warning">{error}</p>}
      {!document && <button type="button" className="confirm-payment" disabled={busy || !preview?.canAuthorize} onClick={authorize}>Confirmar datos y solicitar autorización</button>}
      {document?.status === "authorized" && document.commercialCommitted
        ? <button type="button" disabled={!canExit} onClick={() => onCompleted(document)}>Volver a caja</button>
        : <button type="button" disabled={!canExit} onClick={onBack}>Volver a elegir cómo facturar</button>}
      {!document && history.length > 0 && <details><summary>Recuperar o reimprimir comprobantes registrados</summary><ul>{history.map((d) => <li key={d.id}>
        Factura {d.invoiceType} · {d.environment} · {d.number ?? "sin número"} · {labels[d.status]}
        <button type="button" disabled={busy} onClick={() => run(async () => setDocument(await invoke("get",d.id)))}>Abrir comprobante</button>
      </li>)}</ul></details>}
    </section>
  </div>;
}

