// Private main-process port. No credentials, endpoint selection or SOAP methods cross IPC.
export const ENDPOINTS = Object.freeze({
  homologation: "https://wswhomo.afip.gov.ar/wsfev1/service.asmx",
  production: "https://servicios1.afip.gov.ar/wsfev1/service.asmx",
});
const one = (value) => Array.isArray(value) ? (value.length === 1 ? value[0] : null) : value;
export function createWsfeAdapter({ environment, transport, getAuth }) {
  if (!ENDPOINTS[environment]) throw new Error("Entorno fiscal inválido.");
  if (typeof transport !== "function" || typeof getAuth !== "function") throw new Error("Falta el transporte SOAP/WSAA privado.");
  const call = async (method, args, issuerCuit) => {
    const auth = await getAuth(environment);
    if (auth.environment !== environment || !auth.Token || !auth.Sign || !auth.Cuit) throw new Error("Credenciales de otro entorno o incompletas.");
    if (issuerCuit && String(auth.Cuit) !== issuerCuit) throw new Error("El CUIT representado no coincide con el emisor.");
    return transport({ endpoint: ENDPOINTS[environment], method, args: { Auth: { Token: auth.Token, Sign: auth.Sign, Cuit: auth.Cuit }, ...args } });
  };
  return {
    environment,
    async lastNumber({ pointOfSale, type }) {
      const r = await call("FECompUltimoAutorizado", { PtoVta: pointOfSale, CbteTipo: type });
      if (r.Errors || !Number.isSafeInteger(Number(r.CbteNro)) || Number(r.CbteNro) < 0) throw new Error("No se pudo consultar la numeración.");
      return Number(r.CbteNro);
    },
    async authorize(request) {
      const { snapshot: s, number, date, type } = request;
      const detail = { Concepto: 1, DocTipo: s.receiver.docType, DocNro: s.receiver.docNumber,
        CbteDesde: number, CbteHasta: number, CbteFch: date, ImpTotal: s.payment.totalCents / 100,
        ImpTotConc: s.tax.nonTaxedCents / 100, ImpNeto: s.tax.netCents / 100, ImpOpEx: s.tax.exemptCents / 100,
        ImpTrib: 0, ImpIVA: s.tax.vatCents / 100, MonId: "PES", MonCotiz: 1, CondicionIVAReceptorId: s.receiver.vatConditionId };
      if (s.tax.vat.length) detail.Iva = { AlicIva: s.tax.vat.map((v) => ({ Id: v.id, BaseImp: v.baseCents / 100, Importe: v.amountCents / 100 })) };
      const r = await call("FECAESolicitar", { FeCAEReq: { FeCabReq: { CantReg: 1, PtoVta: s.pointOfSale, CbteTipo: type }, FeDetReq: { FECAEDetRequest: [detail] } } }, s.issuer.cuit);
      const d = one(r.FeDetResp?.FECAEDetResponse);
      if (!d || Number(r.FeCabResp?.PtoVta) !== s.pointOfSale || Number(r.FeCabResp?.CbteTipo) !== type ||
          String(r.FeCabResp?.Cuit) !== s.issuer.cuit || Number(d.CbteDesde) !== number || Number(d.CbteHasta) !== number ||
          Number(d.DocTipo) !== s.receiver.docType || String(d.DocNro) !== s.receiver.docNumber) return { status: "uncertain" };
      if (d.Resultado === "R") return { status: "rejected", codes: (d.Observaciones?.Obs ?? []).map?.((x) => String(x.Code)) ?? [] };
      if (d.Resultado !== "A" || r.Errors) return { status: "uncertain" };
      // Always consult the authorized number before committing: consultation also verifies amounts.
      return this.consult(request);
    },
    async consult({ snapshot: s, number, type, date }) {
      const r = await call("FECompConsultar", { FeCompConsReq: { CbteTipo: type, CbteNro: number, PtoVta: s.pointOfSale } }, s.issuer.cuit);
      const d = r.ResultGet;
      if (!d || r.Errors) return { status: "uncertain" }; // A missing number is NOT permission to emit another.
      const checks = Number(d.CbteDesde) === number && Number(d.CbteHasta) === number &&
        Number(d.CbteTipo) === type && Number(d.PtoVta) === s.pointOfSale &&
        Number(d.DocTipo) === s.receiver.docType && String(d.DocNro) === s.receiver.docNumber &&
        String(d.CbteFch) === date && d.MonId === "PES" && Number(d.MonCotiz) === 1 &&
        Number(d.Concepto) === 1 && Number(d.CondicionIVAReceptorId) === s.receiver.vatConditionId &&
        ["ImpTotal","ImpNeto","ImpIVA","ImpOpEx","ImpTotConc","ImpTrib"].every((key,i) =>
          Math.round(Number(d[key]) * 100) === [s.payment.totalCents,s.tax.netCents,s.tax.vatCents,s.tax.exemptCents,s.tax.nonTaxedCents,0][i]);
      if (!checks || d.Resultado !== "A" || String(d.EmisionTipo) !== "CAE") return { status: "uncertain" };
      return { status: "authorized", number, type, pointOfSale: s.pointOfSale, totalCents: s.payment.totalCents,
        receiverDoc: s.receiver.docNumber, date, cae: String(d.CodAutorizacion), expiresAt: String(d.FchVto), observations: d.Observaciones?.Obs ?? [] };
    },
  };
}
