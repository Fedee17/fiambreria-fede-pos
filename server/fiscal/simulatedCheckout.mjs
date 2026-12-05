export function createSimulatedFiscalCheckout({ serverClient, simulator, today }) {
  async function reservationRpc(operation, identity, fields) {
    const { data, error } = await serverClient.rpc(operation, { ...identity, ...fields });
    if (error) throw error;
    return data;
  }

  return async function submit({ operatorId, pointOfSale, type, checkout }) {
    const { p_request_id: requestId, ...ticket } = checkout;
    const identity = { p_operator_id: operatorId, p_request_id: requestId };
    const existing = await reservationRpc('pos_load_fiscal_test_reservation', identity);
    const lastNumber = existing ? null : await simulator.lastNumber({ pointOfSale, type });
    if (!existing && (!Number.isInteger(lastNumber) || lastNumber < 0 || lastNumber >= 99999999)) {
      throw new Error('El simulador devolvió una numeración inválida.');
    }
    const claim = await reservationRpc('pos_prepare_fiscal_test_sale', identity, {
      p_point_of_sale: pointOfSale,
      p_document_type: type,
      p_document_number: existing?.document_number ?? lastNumber + 1,
      p_document_date: existing?.document_date ?? today(),
      p_checkout: ticket,
    });
    const document = {
      pointOfSale: claim.point_of_sale,
      type: claim.document_type,
      number: claim.document_number,
      date: claim.document_date,
      totalCents: claim.snapshot.totalCents,
    };

    let status = claim.outcome;
    if (!status) try {
      const result = claim.should_send ? await simulator.authorize(document) : await simulator.consult(document);
      const matches = Object.entries(document).every(([key, value]) => result?.document?.[key] === value);
      if (matches && ['authorized', 'rejected'].includes(result.status)) {
        status = result.status;
      }
    } catch {
      // A lost response may follow approval. The durable claim permits consultation only.
    }
    if (!status) return { status: 'uncertain', document };
    return reservationRpc('pos_settle_fiscal_test_sale', identity, { p_status: status, p_document: document });
  };
}
