import { useEffect, useRef, useState } from 'react';
import { requestDriveConnection } from './driveConnection.js';

const errors = new Map([
  ['unauthenticated', 'Volvé a iniciar sesión en el POS para conectar Drive.'],
  ['forbidden', 'Hace falta permiso de gestión para conectar Drive.'],
  ['invalid_attempt', 'La conexión venció o ya se procesó. Volvé a iniciarla si hace falta.'],
  ['reconnect', 'Volvé a conectar Google Drive.'],
  ['not_granted', 'No se autorizó el acceso a Google Drive.'],
]);
const unavailable = 'La conexión con Google Drive no está disponible. Volvé a intentar más tarde.';

export function DriveBackups({ client, callback, visible }) {
  const started = useRef(false);
  const busy = useRef(false);
  const [status, setStatus] = useState(callback ? 'returning' : 'idle');
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!callback || started.current) return;
    started.current = true;
    if (!callback.state) {
      setError(errors.get('invalid_attempt'));
      setStatus('idle');
      return;
    }
    void (async () => {
      try {
        const result = await requestDriveConnection(client, { action: 'complete', ...callback });
        if (result.status === 'pending_folder') {
          setStatus('authorized');
          return;
        }
        setError(errors.get(result.error) ?? unavailable);
      } catch {
        setError(unavailable);
      }
      setStatus('idle');
    })();
  }, [client, callback]);

  async function connect() {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    setStatus('starting');
    try {
      const result = await requestDriveConnection(client, { action: 'start' });
      if (result.url) {
        const url = new URL(result.url);
        if (url.origin === 'https://accounts.google.com' && url.pathname === '/o/oauth2/v2/auth') {
          window.location.assign(url.href);
          return;
        }
      }
      setError(errors.get(result.error) ?? unavailable);
    } catch {
      setError(unavailable);
    }
    busy.current = false;
    setStatus('idle');
  }

  return (
    <section hidden={!visible} className="web-card" aria-labelledby="backups-title">
      <h1 id="backups-title">Respaldos</h1>
      <p className="web-muted">Elegí la cuenta de Google Drive donde se guardarán las copias del negocio.</p>
      {status === 'authorized' ? <p className="web-success" role="status">Permiso de Drive guardado. Falta preparar la carpeta de respaldo.</p>
        : <button className="web-primary" type="button" onClick={connect} disabled={status !== 'idle'}>
          {status === 'returning' ? 'Confirmando permiso…' : status === 'starting' ? 'Abriendo Google…' : 'Conectar Google Drive'}
        </button>}
      {error && <p className="web-error" role="alert">{error}</p>}
    </section>
  );
}
