import { useEffect, useState } from "react";
import { Cashier } from "./Cashier.jsx";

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

export function WebApp({ client }) {
  const [session, setSession] = useState(undefined);

  useEffect(() => {
    if (!client) return;
    const { data } = client.auth.onAuthStateChange((_event, nextSession) => setSession(nextSession));
    return () => data.subscription.unsubscribe();
  }, [client]);

  return (
    <>
      <header className="web-header">
        <div className="web-header-inner">
          <span className="web-brand">Fiambrería Fede</span>
          <span className="web-mode">Modo de prueba</span>
        </div>
      </header>
      <main className="web-main">
        {!client ? <p className="web-card" role="status">Configurá la conexión de Supabase para abrir Caja.</p>
          : session === undefined ? <p role="status">Comprobando sesión…</p>
          : session ? <Cashier key={session.user.id} client={client} userId={session.user.id} />
          : <SignIn client={client} />}
      </main>
    </>
  );
}
