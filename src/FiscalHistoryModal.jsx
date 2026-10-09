import { useEffect, useState } from "react";
export default function FiscalHistoryModal({ onClose, onRefresh }) {
  const [documents,setDocuments] = useState([]);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [selected,setSelected] = useState(null);
  async function call(method,id) {
    const api = window.desktopAPI?.fiscal;
    if (!api) throw new Error("La recuperación requiere Electron.");
    const response = id === undefined ? await api[method]() : await api[method](id);
    if (!response.ok) throw new Error(response.error);
    return response.value;
  }
  const load = async () => setDocuments(await call("list"));
  useEffect(() => { load().catch((e)=>setError(e.message)); },[]);
  const act = async (method,id) => {
    if(busy) return;
    setBusy(true);setError("");
    try {
      const result=await call(method,id);setSelected(result);
      await load();
      if(result.commercialCommitted) await onRefresh();
    } catch(e) {setError(e.message);}
    finally {setBusy(false);}
  };
  return <div className="modal-backdrop"><section className="fiscal-modal fiscal-invoice-modal" role="dialog" aria-modal="true" aria-labelledby="fiscal-history-title">
    <h2 id="fiscal-history-title">Comprobantes y recuperación</h2>
    <p>Consultar un resultado pendiente no vuelve a solicitar una factura. Reimprimir usa la autorización guardada.</p>
    {documents.length === 0 && <p>No hay intentos fiscales registrados.</p>}
    <ul>{documents.map((d)=><li key={d.id}>
      <strong>Factura {d.invoiceType} · {d.environment} · {d.pointOfSale}-{d.number ?? "sin número"}</strong>
      <p>Estado: {d.status} · Impresión: {d.printStatus} · Venta: {d.snapshot.visibleNumber}</p>
      <button type="button" disabled={busy} onClick={()=>setSelected(d)}>Ver datos</button>
      <button type="button" disabled={busy || d.status==="rejected"} onClick={()=>act("recover",d.id)}>Consultar / recuperar</button>
      {d.status==="authorized" && <button type="button" disabled={busy} onClick={()=>act("print",d.id)}>Reimprimir el mismo comprobante</button>}
      {d.status==="prepared" && <p>El intento aún no se envió. Requiere revisión antes de autorizarlo desde su venta.</p>}
      {d.status==="rejected" && <p>Requiere revisión técnica del rechazo. No se reenvía ni libera la numeración automáticamente.</p>}
    </li>)}</ul>
    {selected && <div className="fiscal-preview">
      <p>Identificador: {selected.id}</p>
      <p>Receptor: {selected.snapshot.receiver.name} · {selected.snapshot.receiver.docNumber}</p>
      <p>Total: {new Intl.NumberFormat("es-AR",{style:"currency",currency:"ARS"}).format(selected.snapshot.payment.totalCents/100)}</p>
      {selected.authorization && <p>CAE: {selected.authorization.cae} · Vencimiento: {selected.authorization.expiresAt}</p>}
      <p>{selected.commercialCommitted ? "Venta y stock registrados." : "La venta no se cerró como facturada."}</p>
      <p>Una respuesta de la cola de impresión no confirma la salida física en papel.</p>
    </div>}
    {error && <p role="alert">{error}</p>}
    <button type="button" disabled={busy} onClick={onClose}>Volver a Caja</button>
  </section></div>;
}

