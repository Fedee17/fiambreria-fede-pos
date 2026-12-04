import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { backupArchivePattern } from '../../scripts/backup-web-pos.mjs';
import { DriveAuthorizationError } from './googleDriveAuthorization.mjs';
import { driveFolderMarker, folderFields, identifier, requirePrivateFolder } from './googleDriveFolder.mjs';

const origin = 'https://www.googleapis.com';
const fileFields = 'id,name,mimeType,parents,ownedByMe,shared,trashed,appProperties';
const mimeType = 'application/octet-stream';

function unavailable() {
  return new DriveAuthorizationError('unavailable', 'No se pudo verificar el archivo de respaldo en Google Drive.');
}

function requireSuccess(response) {
  if (response.status === 401) throw new DriveAuthorizationError('reconnect', 'Volvé a conectar Google Drive.');
  if (!response.ok) throw unavailable();
  return response;
}

async function json(response) {
  return requireSuccess(response).json().catch(() => { throw unavailable(); });
}

export function createGoogleDriveBackupStorage({ shopId, accountKey, folderId, accessToken, reserveFileId, fetcher = fetch }) {
  if (!shopId || !accountKey || !identifier.test(folderId ?? '') || !accessToken || typeof reserveFileId !== 'function') {
    throw new TypeError('Falta la conexión autorizada de Google Drive.');
  }
  const marker = driveFolderMarker(shopId, accountKey);
  let listed = new Map();

  async function request(path, query, options = {}) {
    const url = new URL(path, origin);
    url.search = new URLSearchParams(query);
    try {
      return await fetcher(url, {
        ...options,
        headers: { Authorization: `Bearer ${accessToken}`, ...options.headers },
        redirect: 'error',
        signal: AbortSignal.timeout(300_000),
      });
    } catch {
      throw unavailable();
    }
  }

  const getFile = (id, fields = fileFields) => request(`/drive/v3/files/${id}`, { fields });

  async function checkFolder() {
    requirePrivateFolder(await json(await getFile(folderId, folderFields)), folderId, marker);
  }

  function ownsFile(file) {
    return typeof file?.id === 'string' && identifier.test(file.id) && backupArchivePattern.test(file.name) &&
      file.mimeType === mimeType && file.parents?.length === 1 && file.parents[0] === folderId &&
      file.ownedByMe === true && file.shared === false && file.trashed === false &&
      file.appProperties?.posBackupArchive === marker;
  }

  async function currentFile(name) {
    const id = listed.get(name);
    if (!id) throw unavailable();
    const file = await json(await getFile(id));
    if (!ownsFile(file) || file.id !== id || file.name !== name) throw unavailable();
    return id;
  }

  return {
    async list() {
      await checkFolder();
      const files = new Map();
      const pages = new Set();
      let pageToken;
      do {
        const page = await json(await request('/drive/v3/files', {
          q: `'${folderId}' in parents and trashed = false and appProperties has { key='posBackupArchive' and value='${marker}' }`,
          fields: `nextPageToken,incompleteSearch,files(${fileFields})`,
          spaces: 'drive', pageSize: 100, ...(pageToken && { pageToken }),
        }));
        if (page?.incompleteSearch || !Array.isArray(page?.files)) throw unavailable();
        for (const file of page.files) {
          if (!ownsFile(file) || files.has(file.name)) throw unavailable();
          files.set(file.name, file.id);
        }
        pageToken = page.nextPageToken;
        if (pageToken && pages.has(pageToken)) throw unavailable();
        pages.add(pageToken);
      } while (pageToken);
      listed = files;
      return [...files.keys()];
    },

    async upload({ date, name, path }) {
      if (backupArchivePattern.exec(name)?.[1] !== date) throw unavailable();
      await checkFolder();
      const id = await reserveFileId({ shopId, accountKey, folderId, date }, async () => {
        const result = await json(await request('/drive/v3/files/generateIds', { count: 1, space: 'drive' }));
        const candidate = result?.ids?.[0];
        if (typeof candidate !== 'string' || !identifier.test(candidate)) throw unavailable();
        return candidate;
      });
      if (typeof id !== 'string' || !identifier.test(id)) throw unavailable();
      let response = await getFile(id);
      if (response.status === 404) {
        const boundary = randomUUID();
        const metadata = { id, name, mimeType, parents: [folderId], appProperties: { posBackupArchive: marker } };
        const start = Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`);
        const end = Buffer.from(`\r\n--${boundary}--\r\n`);
        const size = (await stat(path)).size;
        async function* multipart() {
          yield start;
          yield* createReadStream(path);
          yield end;
        }
        response = await request('/upload/drive/v3/files', { uploadType: 'multipart', fields: fileFields }, {
          method: 'POST', duplex: 'half', body: Readable.from(multipart()),
          headers: { 'Content-Type': `multipart/related; boundary=${boundary}`, 'Content-Length': String(start.length + size + end.length) },
        });
        if (response.status === 409) response = await getFile(id);
      }
      const file = await json(response);
      if (!ownsFile(file) || file.id !== id || backupArchivePattern.exec(file.name)?.[1] !== date) throw unavailable();
      listed.set(file.name, id);
      return file.name;
    },

    async download(name, path) {
      const id = await currentFile(name);
      const response = requireSuccess(await request(`/drive/v3/files/${id}`, { alt: 'media' }));
      if (!response.body) throw unavailable();
      await pipeline(Readable.fromWeb(response.body), createWriteStream(path, { flags: 'wx' }));
    },

    async trash(name) {
      await checkFolder();
      const id = await currentFile(name);
      requireSuccess(await request(`/drive/v3/files/${id}`, { fields: 'id' }, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }),
      }));
      listed.delete(name);
    },
  };
}
