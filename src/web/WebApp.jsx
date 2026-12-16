import { useEffect, useState } from "react";
import { Archive, CashRegister, ClipboardText, House, Package, Stack, Truck } from "@phosphor-icons/react";
import { CashierTab } from "./CashierTab.jsx";
import { DriveBackups } from "./DriveBackups.jsx";
import { NewRealProduct, RealProducts } from "./RealProducts.jsx";
import { RealReceipts } from "./RealReceipts.jsx";
import { StockLookup } from "./StockLookup.jsx";
import logo from "./fiambreria-fede-logo.png";

function SignIn({ client }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function signIn(event) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const { error: authError } = await client.auth.signInWithPassword({
        email: String(fields.get("email")).trim(),
        password: String(fields.get("password")),
      });
      if (authError) setError("No se pudo iniciar sesión. Revisá tu correo y contraseña.");
    } catch {
      setError("No se pudo conectar. Volvé a intentar.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="web-card web-signin" aria-labelledby="signin-title">
      <h1 id="signin-title">Iniciar sesión</h1>
      <form onSubmit={signIn}>
        <label>Correo electrónico<input name="email" type="email" autoComplete="username" required /></label>
        <label>Contraseña<input name="password" type="password" autoComplete="current-password" required /></label>
        {error && <p className="web-error" role="alert">{error}</p>}
        <button className="web-primary" disabled={busy}>{busy ? "Ingresando…" : "Ingresar"}</button>
      </form>
    </section>
  );
}

const catalogViews = [["products", "Productos", Package], ["suppliers", "Proveedores", Truck]];
const cashierViews = [["home", "Inicio", House], ["cashier", "Caja", CashRegister]];
const managementViews = [...catalogViews, ["purchases", "Compras", ClipboardText], ["stock", "Stock", Stack]];
const backupView = ["backups", "Respaldos", Archive];
const pendingViews = new Set(["suppliers"]);

function PosIdentity({ showTrialMode = false }) {
  return (
    <div className="web-header-inner">
      <div className="web-brand">
        <img className="web-brand-logo" src={logo} alt="Fiambrería Fede" width="150" height="150" />
        <span className="web-brand-name" aria-hidden="true">Fiambrería <strong>Fede</strong></span>
      </div>
      {showTrialMode && <span className="web-mode">Modo de prueba</span>}
    </div>
  );
}

function PosNavigation({ view, onSelect, canManage, showBackups }) {
  const sections = [cashierViews];
  if (canManage) {
    sections.push(showBackups ? [...managementViews, backupView] : managementViews);
  }

  return (
    <nav className="web-nav" aria-label="Operaciones">
      {sections.map((section) => (
        <ul key={section[0][0]} className="web-nav-group">
          {section.map(([id, label, Icon]) => (
            <li key={id}>
              <button type="button" aria-current={view === id ? "page" : undefined} onClick={() => onSelect(id)}>
                <Icon size={21} aria-hidden="true" />
                <span>{label}{pendingViews.has(id) && <small className="web-nav-status">Pendiente</small>}</span>
              </button>
            </li>
          ))}
        </ul>
      ))}
    </nav>
  );
}

function PointOfSale({ client, userId, driveEnabled, driveCallback, simulateFiscalSale }) {
  const [view, setView] = useState(driveCallback ? "backups" : "cashier");
  const [canManage, setCanManage] = useState(null);
  const [stockTarget, setStockTarget] = useState(null);
  const [creations, setCreations] = useState({});
  const showingCreation = Object.hasOwn(creations, view);
  const pendingModule = pendingViews.has(view) && managementViews.find(([id]) => id === view);

  function openCreation(origin, barcode = "") {
    setCreations((current) => ({ ...current, [origin]: barcode }));
  }

  function closeCreation(origin) {
    setCreations(({ [origin]: _closed, ...remaining }) => remaining);
  }

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const { data } = await client.rpc("pos_can_manage").abortSignal(controller.signal);
        if (!controller.signal.aborted) setCanManage(data === true);
      } catch {
        if (!controller.signal.aborted) setCanManage(false);
      }
    })();
    return () => controller.abort();
  }, [client]);

  const showBackups = driveEnabled && canManage;

  return (
    <div className="web-layout">
      <header className="web-header web-navigation">
        <PosIdentity />
        <PosNavigation view={view} onSelect={(nextView) => {
          if (nextView === "stock") setStockTarget(null);
          setView(nextView);
        }} canManage={canManage} showBackups={showBackups} />
      </header>
      <main className={view === "cashier" ? "web-main web-main-cashier" : "web-main"}>
        <CashierTab client={client} userId={userId} visible={view === "cashier"} homeVisible={view === "home"}
          canManage={canManage} simulateFiscalSale={simulateFiscalSale} onOpenCashier={() => setView("cashier")}
          onOpenStock={(id) => { setStockTarget(id ?? null); setView("stock"); }} />
        {canManage && <div hidden={view !== "products" || showingCreation}>
          <RealProducts client={client} visible={view === "products" && !showingCreation}
            onCreate={() => openCreation("products")} />
        </div>}
        {canManage && view === "stock" && !showingCreation && <StockLookup key={stockTarget ?? "search"} client={client} initialProductId={stockTarget}
          onCreate={(barcode) => openCreation("stock", barcode)} onOpenReceipts={() => setView("purchases")} />}
        {canManage && <RealReceipts client={client} userId={userId} visible={view === "purchases"} />}
        {canManage && pendingModule && <section aria-labelledby="pending-module">
          <div className="web-page-heading"><h1 id="pending-module">{pendingModule[1]}</h1></div>
          <p className="web-warning">Este módulo está pendiente de conexión con los datos reales.</p>
        </section>}
        {canManage && Object.entries(creations).map(([origin, barcode]) => (
          <div key={origin} className="web-new-product" hidden={view !== origin}>
            <NewRealProduct client={client} initialBarcode={barcode} onClose={() => closeCreation(origin)} />
          </div>
        ))}
        {showBackups && <DriveBackups client={client} callback={driveCallback} visible={view === "backups"} />}
        {view === "backups" && canManage === null && <p role="status">Comprobando permisos…</p>}
        {view === "backups" && canManage === false && <p className="web-card" role="alert">Hace falta permiso de gestión para conectar Drive.</p>}
      </main>
    </div>
  );
}

export function WebApp({ client, driveEnabled = false, driveCallback = null, simulateFiscalSale }) {
  const [session, setSession] = useState(undefined);

  useEffect(() => {
    if (!client) return;
    const { data } = client.auth.onAuthStateChange((_event, nextSession) => setSession(nextSession));
    return () => data.subscription.unsubscribe();
  }, [client]);

  if (client && session) {
    return <PointOfSale key={session.user.id} client={client} userId={session.user.id}
      driveEnabled={driveEnabled} driveCallback={driveEnabled ? driveCallback : null}
      simulateFiscalSale={simulateFiscalSale} />;
  }

  return (
    <>
      <header className="web-header">
        <PosIdentity />
      </header>
      <main className="web-main">
        {!client ? <p className="web-card" role="status">Configurá la conexión de Supabase para abrir Caja.</p>
          : session === undefined ? <p role="status">Comprobando sesión…</p>
          : <SignIn client={client} />}
      </main>
    </>
  );
}
