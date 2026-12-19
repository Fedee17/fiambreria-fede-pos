import { createHash } from 'node:crypto';
import { DriveAuthorizationError } from './googleDriveAuthorization.mjs';

const driveApi = 'https://www.googleapis.com/drive/v3/';
const folderType = 'application/vnd.google-apps.folder';
export const folderFields = 'id,mimeType,ownedByMe,shared,trashed,appProperties,capabilities(canAddChildren)';
export const identifier = /^[A-Za-z0-9_-]{1,200}$/;

function keyFor(...values) {
  return createHash('sha256').update(JSON.stringify(values)).digest('base64url');
}

export function driveFolderMarker(shopId, accountKey) {
  return keyFor('pos-drive-folder-v1', shopId, accountKey);
}

export function requirePrivateFolder(folder, folderId, marker) {
  if (folder?.id !== folderId || folder.mimeType !== folderType || folder.ownedByMe !== true ||
      folder.shared !== false || folder.trashed !== false || folder.appProperties?.posBackup !== marker ||
      folder.capabilities?.canAddChildren !== true) {
    throw new DriveAuthorizationError('folder_unusable', 'La carpeta debe estar disponible, ser privada y pertenecer a la cuenta autorizada.');
  }
}

function unavailable() {
  return new DriveAuthorizationError('unavailable', 'No se pudo preparar la carpeta de Google Drive. Volvé a intentar.');
}

export function createGoogleDriveFolder({ reservations, fetcher = fetch }) {
  async function request(token, path, query, body) {
    const url = new URL(path, driveApi);
    url.search = new URLSearchParams(query);
    const headers = { Authorization: `Bearer ${token}` };
    if (body) headers['Content-Type'] = 'application/json';
    try {
      return await fetcher(url, {
        headers, method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
        redirect: 'error', signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw unavailable();
    }
  }

  async function read(response) {
    if (response.status === 401) {
      throw new DriveAuthorizationError('reconnect', 'Volvé a conectar Google Drive.');
    }
    if (!response.ok) throw unavailable();
    return response.json().catch(() => { throw unavailable(); });
  }

  async function reserveFolder(token, identity) {
    const existing = await reservations.find(identity);
    if (existing) return existing;
    const generated = await read(await request(token, 'files/generateIds', { count: 1, space: 'drive' }));
    const candidate = generated?.ids?.[0];
    if (typeof candidate !== 'string' || !identifier.test(candidate)) throw unavailable();
    // La reserva debe devolver siempre el ID ganador de forma atómica y persistirse antes de crear la carpeta.
    return reservations.reserve({ ...identity, candidate });
  }

  return {
    async ensure({ shopId, actorId, accessToken }) {
      if (!shopId || !actorId || !accessToken) throw new TypeError('Falta la autorización para preparar la carpeta.');
      const account = await read(await request(accessToken, 'about', { fields: 'user(permissionId)' }));
      const permissionId = account?.user?.permissionId;
      if (typeof permissionId !== 'string' || !permissionId || permissionId.length > 200) throw unavailable();
      const accountKey = keyFor('pos-drive-account-v1', permissionId);
      const folderId = await reserveFolder(accessToken, { shopId, actorId, accountKey });
      if (typeof folderId !== 'string' || !identifier.test(folderId)) throw unavailable();

      const marker = driveFolderMarker(shopId, accountKey);
      const getFolder = () => request(accessToken, `files/${folderId}`, { fields: folderFields });
      let response = await getFolder();
      if (response.status === 404) {
        response = await request(accessToken, 'files', { fields: folderFields }, {
          id: folderId, name: 'Respaldos del POS', mimeType: folderType,
          appProperties: { posBackup: marker },
        });
        if (response.status === 409) response = await getFolder();
      }

      requirePrivateFolder(await read(response), folderId, marker);
      return { folderId, accountKey };
    },
  };
}
