import { useEffect, useState } from "react";
import { Archive, CashRegister, ChartLineUp, ClipboardText, GearSix, House, Package, Stack, Tag, Truck } from "@phosphor-icons/react";
import { CashierTab } from "./CashierTab.jsx";
import { CashSettings } from "./CashSettings.jsx";
import { Dashboard } from "./Dashboard.jsx";
import { DriveBackups } from "./DriveBackups.jsx";
import { Promotions } from "./Promotions.jsx";
import { NewRealProduct, RealProducts } from "./RealProducts.jsx";
import { RealReceipts } from "./RealReceipts.jsx";
import { RealSuppliers } from "./RealSuppliers.jsx";
import { StockLookup } from "./StockLookup.jsx";
import { serverRejected } from "./usePendingOperation.js";
import logo from "./fiambreria-fede-logo.png";
import "./signin.css";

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
    <section className="web-signin" aria-labelledby="signin-title">
      <form onSubmit={signIn}>
        <div className="web-signin-fields">
          <h1 id="signin-title">Iniciar sesión</h1>
          <label>Correo electrónico<input name="email" type="email" autoComplete="username" required /></label>
          <label>Contraseña<input name="password" type="password" autoComplete="current-password" required /></label>
          {error && <p className="web-error" role="alert">{error}</p>}
        </div>
        <div className="web-signin-strip">
          <button className="web-primary" disabled={busy}>{busy ? "Ingresando…" : "Ingresar"}</button>
        </div>
      </form>
    </section>
  );
}

const cashierViews = [["home", "Inicio", House], ["cashier", "Caja", CashRegister]];
const managementViews = [["dashboard", "Tablero", ChartLineUp], ["products", "Productos", Package], ["promotions", "Promociones", Tag], ["suppliers", "Proveedores", Truck], ["purchases", "Compras", ClipboardText], ["stock", "Stock", Stack], ["settings", "Configuración", GearSix]];
const backupView = ["backups", "Respaldos", Archive];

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
                <span>{label}</span>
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

  function openCreation(origin, barcode = "") {
    setCreations((current) => ({ ...current, [origin]: barcode }));
  }

  function closeCreation(origin) {
    setCreations(({ [origin]: _closed, ...remaining }) => remaining);
  }

  useEffect(() => {
    const controller = new AbortController();
    let retry;
    async function check() {
      const { data, error } = await client.rpc("pos_can_manage").abortSignal(controller.signal)
        .then((result) => result, (failure) => ({ error: failure }));
      if (controller.signal.aborted) return;
      setCanManage(data === true);
      // Opened without connection: the other modules appear when it comes back.
      if (error && (!serverRejected(error) || error.code === "42501")) retry = setTimeout(check, 10000);
    }
    void check();
    return () => {
      controller.abort();
      clearTimeout(retry);
    };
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
        {canManage && <Dashboard client={client} visible={view === "dashboard"}
          onOpenStock={(id) => { setStockTarget(id); setView("stock"); }} />}
        {canManage && <div hidden={view !== "products" || showingCreation}>
          <RealProducts client={client} visible={view === "products" && !showingCreation}
            onCreate={() => openCreation("products")} />
        </div>}
        {canManage && view === "stock" && !showingCreation && <StockLookup key={stockTarget ?? "search"} client={client} initialProductId={stockTarget}
          onCreate={(barcode) => openCreation("stock", barcode)} onOpenReceipts={() => setView("purchases")} />}
        {canManage && <div hidden={view !== "suppliers"}><RealSuppliers client={client} visible={view === "suppliers"} /></div>}
        {canManage && <RealReceipts client={client} userId={userId} visible={view === "purchases"} />}
        {canManage && <Promotions client={client} visible={view === "promotions"} />}
        {canManage && <CashSettings client={client} visible={view === "settings"} />}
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

// Without connection an expired session cannot be renewed, but it stays saved until it is closed or
// the server refuses it: Caja opens with it and renews it when the connection is back.
function savedSession(client) {
  try {
    const session = JSON.parse(localStorage.getItem(client.auth.storageKey));
    return session?.user?.id && session.refresh_token ? session : null;
  } catch {
    return null;
  }
}

export function WebApp({ client, driveEnabled = false, driveCallback = null, simulateFiscalSale }) {
  const [session, setSession] = useState(() => (client && savedSession(client)) ?? undefined);

  useEffect(() => {
    if (!client) return;
    const { data } = client.auth.onAuthStateChange((_event, nextSession) => setSession(nextSession ?? savedSession(client)));
    return () => data.subscription.unsubscribe();
  }, [client]);

  if (client && session) {
    return <PointOfSale key={session.user.id} client={client} userId={session.user.id}
      driveEnabled={driveEnabled} driveCallback={driveEnabled ? driveCallback : null}
      simulateFiscalSale={simulateFiscalSale} />;
  }

  return (
    <div className="web-signin-page">
      <header className="web-signin-brand">
        <img className="web-brand-logo web-signin-logo" src={logo} alt="Fiambrería Fede" width="150" height="150" />
      </header>
      <main className="web-signin-main">
        {!client ? <p className="web-notice" role="status">Configurá la conexión de Supabase para abrir Caja.</p>
          : session === undefined ? <p className="web-notice" role="status">Comprobando sesión…</p>
          : <SignIn client={client} />}
      </main>
    </div>
  );
}
