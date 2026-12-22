import { useEffect, useRef, useState } from 'react';
import { requestDriveConnection } from './driveConnection.js';
import './settings.css';

const errors = new Map([
  ['unauthenticated', 'Volvé a iniciar sesión en el POS para conectar Drive.'],
  ['forbidden', 'Hace falta permiso de gestión para conectar Drive.'],
  ['invalid_attempt', 'La conexión venció o ya se procesó. Volvé a iniciarla si hace falta.'],
  ['reconnect', 'Volvé a conectar Google Drive.'],
  ['not_granted', 'No se autorizó el acceso a Google Drive.'],
  ['folder_unusable', 'La carpeta debe seguir disponible y privada en la cuenta autorizada.'],
]);
const unavailable = 'La conexión con Google Drive no está disponible. Volvé a intentar más tarde.';

async function driveRequest(client, fields) {
  const result = await requestDriveConnection(client, fields);
  if (result.error) throw new Error(errors.get(result.error) ?? unavailable);
  return result;
}

export function DriveBackups({ client, callback, visible }) {
  const opened = useRef(false);
  const busy = useRef(false);
  const [status, setStatus] = useState(null);
  const [action, setAction] = useState(null);
  const [error, setError] = useState(null);

  async function run(operation, work) {
    if (busy.current) return;
    busy.current = true;
    setAction(operation);
    setError(null);
    try {
      await work();
    } catch (error) {
      setError([...errors.values()].includes(error.message) ? error.message : unavailable);
    } finally {
      busy.current = false;
      setAction(null);
    }
  }

  async function updateConnection(operation) {
    const result = await driveRequest(client, { action: operation });
    setStatus(result.status);
  }

  useEffect(() => {
    if (!visible || opened.current) return;
    opened.current = true;
    void run(callback ? 'complete' : 'status', async () => {
      if (callback) {
        // Conserva el estado anterior de Drive si se deniega una nueva autorización.
        await updateConnection('status');
        const result = await driveRequest(client, { action: 'complete', ...callback });
        setStatus(result.status);
        setAction('prepare');
        await updateConnection('prepare');
      } else {
        await updateConnection('status');
      }
    });
  }, [client, callback, visible]);

  function connect() {
    void run('start', async () => {
      const { url } = await driveRequest(client, { action: 'start' });
      const target = new URL(url);
      if (target.origin !== 'https://accounts.google.com' || target.pathname !== '/o/oauth2/v2/auth') throw new Error(unavailable);
      window.location.assign(target.href);
    });
  }

  const state = error ? 'error' : action ? 'busy' : status ?? 'busy';
  return (
    <section hidden={!visible} className="backups-page" aria-labelledby="backups-title">
      <div className="web-page-heading"><h1 id="backups-title">Respaldos</h1></div>
      <article className="backups-tag" data-state={state}>
        <div className="backups-tag-body">
          <svg aria-hidden="true" viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
            <path d="M8.5 3.5h7l6 10.5-3.5 6h-12L2.5 14z" /><path d="M8.5 3.5 15 14.5H2.5M15.5 3.5 9 14.5l-3 5.5M21.5 14H9" />
          </svg>
          <div>
            <h2>Google Drive</h2>
            <p className="web-muted">Elegí la cuenta de Google Drive donde se guardarán las copias del negocio.</p>
          </div>
        </div>
        <div className="backups-tag-strip">
          {action === 'status' && <p role="status">Comprobando conexión…</p>}
          {action === 'complete' && <p role="status">Confirmando permiso…</p>}
          {action === 'prepare' && <p role="status">Preparando carpeta…</p>}
          {status === 'ready' && <p role="status">Drive conectado. Los respaldos automáticos todavía no están activos.</p>}
          {status === 'pending_folder' && !action && <p>Permiso guardado. Falta preparar la carpeta.</p>}
          {status === 'disconnected' && !action && !error && <p>Sin conectar</p>}
          {error && <p role="alert">{error}</p>}
        </div>
      </article>
      <div className="backups-actions">
        {status === 'pending_folder' && <button className="web-primary" type="button"
          onClick={() => void run('prepare', () => updateConnection('prepare'))} disabled={Boolean(action)}>Preparar carpeta</button>}
        {status === null && error && <button className="web-quiet" type="button"
          onClick={() => void run('status', () => updateConnection('status'))} disabled={Boolean(action)}>Revisar conexión</button>}
        {status && <button className={status === 'disconnected' ? 'web-primary' : 'web-quiet'} type="button"
          onClick={connect} disabled={Boolean(action)}>
          {action === 'start' ? 'Abriendo Google…' : status === 'disconnected' ? 'Conectar Google Drive' : 'Volver a conectar Drive'}
        </button>}
      </div>
    </section>
  );
}
