import QRCode from "qrcode";

const escape = (v) => String(v ?? "").replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const money = (cents) => new Intl.NumberFormat("es-AR",{style:"currency",currency:"ARS"}).format(cents / 100);
export function buildQrUrl(snapshot, authorization) {
  const a = authorization;
  const date = a.date.slice(0,4) + "-" + a.date.slice(4,6) + "-" + a.date.slice(6,8);
  const value = { ver:1,fecha:date,cuit:Number(snapshot.issuer.cuit),ptoVta:a.pointOfSale,tipoCmp:a.type,nroCmp:a.number,
    importe:a.totalCents/100,moneda:"PES",ctz:1,tipoDocRec:snapshot.receiver.docType,nroDocRec:Number(snapshot.receiver.docNumber),
    tipoCodAut:"E",codAut:Number(a.cae) };
  return "https://www.arca.gob.ar/fe/qr/?p=" + encodeURIComponent(Buffer.from(JSON.stringify(value),"utf8").toString("base64"));
}
export async function renderInvoice({ snapshot:s, authorization:a, reprint=false }) {
  if (!a?.cae || !s?.issuer || a.totalCents !== s.payment.totalCents) throw new Error("Comprobante incompleto.");
  const qr = await QRCode.toDataURL(buildQrUrl(s,a),{ errorCorrectionLevel:"M",margin:4,width:240 });
  const lines = s.items.map((i) => "<tr><td>" + escape(i.name) + "<br>" + escape(i.quantityMilli/1000) + " × " + escape(money(i.unitPriceCents)) + "</td><td>" + escape(money(i.totalCents)) + "</td></tr>").join("");
  return '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'"><style>body{font:12px Arial;color:#000;width:70mm;margin:0 auto}h1,h2{text-align:center}table{width:100%;border-collapse:collapse}td{vertical-align:top;padding:4px 0}td:last-child{text-align:right}img{display:block;width:38mm;height:38mm;margin:auto}p{overflow-wrap:anywhere}@page{margin:3mm}</style></head><body>' +
    (s.environment !== "production" ? "<h2>HOMOLOGACIÓN<br>SIN VALIDEZ FISCAL</h2>" : "") +
    "<h1>Factura " + escape(s.invoiceType) + "</h1><p>" + (reprint ? "REIMPRESIÓN" : "ORIGINAL") + "</p>" +
    "<p>" + escape(s.issuer.name) + "<br>CUIT: " + escape(s.issuer.cuit) + "<br>" + escape(s.issuer.address) +
    "<br>IVA: " + escape(s.issuer.vatCondition) + "<br>Ingresos Brutos: " + escape(s.issuer.grossIncome) +
    "<br>Inicio de actividades: " + escape(s.issuer.activityStart) + "</p><p>Código " + escape(a.type) +
    " · " + String(a.pointOfSale).padStart(5,"0") + "-" + String(a.number).padStart(8,"0") + "<br>Fecha: " + escape(a.date) + "</p>" +
    "<p>Receptor: " + escape(s.receiver.name) + "<br>" + escape(s.receiver.address) + "<br>Documento: " + escape(s.receiver.docNumber) +
    "<br>Condición IVA (código): " + escape(s.receiver.vatConditionId) + "</p><table>" + lines + "</table>" +
    "<p>Neto gravado: " + escape(money(s.tax.netCents)) + "<br>IVA: " + escape(money(s.tax.vatCents)) +
    "<br>Exento: " + escape(money(s.tax.exemptCents)) + "<br>No gravado: " + escape(money(s.tax.nonTaxedCents)) + "</p>" +
    "<h2>Total " + escape(money(a.totalCents)) + "</h2><p>CAE: " + escape(a.cae) + "<br>Vencimiento CAE: " + escape(a.expiresAt) +
    '</p><img alt="QR del comprobante" src="' + qr + '"></body></html>';
}
// deviceName is provisioned only in main from the installed Windows printer name.
// A successful callback means spooled, never proof of physical paper delivery.
export function createElectronPrinter({ BrowserWindow, deviceName, layoutApproved=false }) {
  return {
    async print(document) {
      if (!layoutApproved || !deviceName) throw new Error("Falta aprobar el formato e identificar la impresora instalada.");
      const html = await renderInvoice(document);
      const window = new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
      try {
        window.webContents.setWindowOpenHandler(()=>({action:"deny"}));
        window.webContents.on("will-navigate",(event)=>event.preventDefault());
        await window.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
        const printers = await window.webContents.getPrintersAsync();
        if (!printers.some((p)=>p.name===deviceName)) throw new Error("La impresora configurada no está instalada.");
        await new Promise((resolve,reject)=>{
          const timeout=setTimeout(()=>reject(new Error("Resultado de impresión incierto.")),30000);
          window.webContents.print({silent:true,deviceName,printBackground:true,margins:{marginType:"none"}},(success)=>{
            clearTimeout(timeout);
            if(success) resolve(); else reject(new Error("No se confirmó la impresión."));
          });
        });
      } finally { if(!window.isDestroyed()) window.destroy(); }
    },
  };
}

