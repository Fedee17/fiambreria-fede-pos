export function registerFiscalIpc(ipcMain, service, trustedSender) {
  const methods = { configuration: 0, preview: 1, prepare: 1, get: 1, list: 0, authorize: 1, recover: 1, print: 1 };
  for (const [method,count] of Object.entries(methods)) {
    ipcMain.handle("fiscal:" + method, async (event, ...args) => {
      if (!trustedSender(event) || args.length !== count) return { ok: false, error: "Solicitud fiscal no permitida." };
      try {
        if (args.length && JSON.stringify(args[0]).length > 250000) throw new Error("La solicitud es demasiado grande.");
        return { ok: true, value: await service[method](...args) };
      } catch {
        // Never relay arbitrary adapter/SQL/WSAA messages to React.
        return { ok: false, error: "No pudimos completar la operación fiscal. Revisá los datos o recuperá el comprobante antes de intentar nuevamente." };
      }
    });
  }
}

