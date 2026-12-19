import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const driveScope = 'https://www.googleapis.com/auth/drive.file';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const attemptLifetime = 10 * 60 * 1000;

function digest(value) {
  return createHash('sha256').update(value).digest('base64url');
}

function credentialCipher(key) {
  if (!(key instanceof Uint8Array) || key.length !== 32) {
    throw new TypeError('Falta la clave de cifrado de las autorizaciones de Drive.');
  }
  const secret = Buffer.from(key);
  const context = (shopId) => Buffer.from(`pos-backup:google-drive:v1:${shopId}`, 'utf8');
  return {
    seal(shopId, token) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', secret, iv);
      cipher.setAAD(context(shopId));
      const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
      return `v1.${Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url')}`;
    },
    open(shopId, value) {
      if (typeof value !== 'string' || !value.startsWith('v1.')) throw new Error('Credencial inválida.');
      const bytes = Buffer.from(value.slice(3), 'base64url');
      if (bytes.length <= 28) throw new Error('Credencial inválida.');
      const decipher = createDecipheriv('aes-256-gcm', secret, bytes.subarray(0, 12));
      decipher.setAAD(context(shopId));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}

export class DriveAuthorizationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DriveAuthorizationError';
    this.code = code;
  }
}

export function createGoogleDriveAuthorization({
  clientId, clientSecret, redirectUri, encryptionKey, attempts, credentials, fetcher = fetch, now = Date.now,
}) {
  const callback = new URL(redirectUri);
  if (!clientId || !clientSecret || callback.protocol !== 'https:' ||
      callback.username || callback.password || callback.hash || callback.search) {
    throw new TypeError('Configuración de autorización de Google Drive inválida.');
  }
  const cipher = credentialCipher(encryptionKey);

  async function tokenRequest(fields) {
    let response;
    let payload;
    try {
      response = await fetcher(tokenEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...fields }),
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
      payload = await response.json();
    } catch {
      throw new DriveAuthorizationError('unavailable', 'Google Drive no respondió. Reintentá en unos minutos.');
    }
    if (!response.ok) {
      if (payload?.error === 'invalid_grant') {
        throw new DriveAuthorizationError('reconnect', 'Volvé a conectar Google Drive.');
      }
      throw new DriveAuthorizationError('unavailable', 'Google rechazó la solicitud de autorización de Drive.');
    }
    if (typeof payload?.access_token !== 'string' || !payload.access_token ||
        typeof payload.token_type !== 'string' || payload.token_type.toLowerCase() !== 'bearer') {
      throw new DriveAuthorizationError('unavailable', 'Google no devolvió un acceso válido a Drive.');
    }
    return payload;
  }

  return {
    // Los identificadores vienen de la sesión de gestión validada por el servidor.
    async start({ shopId, actorId }) {
      if (!shopId || !actorId) throw new TypeError('Falta la sesión de gestión.');
      const state = randomBytes(32).toString('base64url');
      const verifier = randomBytes(32).toString('base64url');
      await attempts.create({
        stateDigest: digest(state), shopId, actorId, verifier, expiresAt: now() + attemptLifetime,
      });
      const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      url.search = new URLSearchParams({
        client_id: clientId, redirect_uri: callback.href, response_type: 'code',
        scope: driveScope, access_type: 'offline', prompt: 'consent', state,
        code_challenge: digest(verifier), code_challenge_method: 'S256',
      });
      return url.href;
    },
    async complete({ shopId, actorId, state, code, error }) {
      if (!shopId || !actorId || typeof state !== 'string' || !/^[\w-]{43}$/.test(state)) {
        throw new DriveAuthorizationError('invalid_attempt', 'Iniciá de nuevo la conexión con Drive.');
      }
      // El consumo debe ser atómico y comprobar actor, negocio y expiración antes de retirar el intento.
      const attempt = await attempts.consume({ stateDigest: digest(state), shopId, actorId, now: now() });
      if (!attempt) {
        throw new DriveAuthorizationError('invalid_attempt', 'Iniciá de nuevo la conexión con Drive.');
      }
      if (error || typeof code !== 'string' || !code) {
        throw new DriveAuthorizationError('not_granted', 'No se autorizó el acceso a Google Drive.');
      }
      const payload = await tokenRequest({
        grant_type: 'authorization_code', code, redirect_uri: callback.href, code_verifier: attempt.verifier,
      });
      if (typeof payload.scope !== 'string' || !payload.scope.split(/\s+/).includes(driveScope) ||
          typeof payload.refresh_token !== 'string' || !payload.refresh_token) {
        throw new DriveAuthorizationError('not_granted', 'Google no concedió acceso continuo a los archivos de respaldo.');
      }
      await credentials.savePending({ shopId, actorId, encryptedToken: cipher.seal(shopId, payload.refresh_token) });
    },
    async refresh({ shopId, encryptedToken }) {
      let refreshToken;
      try {
        if (!shopId) throw new Error('Falta el negocio.');
        refreshToken = cipher.open(shopId, encryptedToken);
      } catch {
        throw new DriveAuthorizationError('reconnect', 'Volvé a conectar Google Drive.');
      }
      const payload = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
      return payload.access_token;
    },
  };
}
