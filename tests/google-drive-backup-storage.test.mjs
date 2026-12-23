import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import test from 'node:test';
import { runConnectedBackup } from '../server/backups/driveBackupWorker.mjs';
import { driveFolderMarker } from '../server/backups/googleDriveFolder.mjs';

const identity = { shopId: 'TEST-shop', accountKey: 'TEST-account', folderId: 'TEST-folder' };
const marker = driveFolderMarker(identity.shopId, identity.accountKey);
const settings = { service: 'TEST-pos', recipient: 'age1test', now: new Date('2026-12-05T02:30:00Z') };
const nameFor = (date, bytes) => `fiambreria-fede-pos-${date}-${createHash('sha256').update(bytes).digest('hex')}.dump.age`;

function fixture({
  loseResponse = false, corrupt = false, sharedFolder = false, previousCopies = 30,
  overlap = false, archiveBytes, interrupted = false, sessionOrigin = 'https://www.googleapis.com',
} = {}) {
  const archiveMeta = {
    parents: [identity.folderId], mimeType: 'application/octet-stream', shared: false,
    trashed: false, ownedByMe: true, appProperties: { posBackupArchive: marker },
  };
  const files = new Map(Array.from({ length: previousCopies }, (_, index) => {
    const id = `TEST-old-${index}`;
    const bytes = Buffer.from('TEST-old');
    const date = new Date(Date.UTC(2026, 11, 3 - index)).toISOString().slice(0, 10);
    return [id, { ...archiveMeta, id, name: nameFor(date, bytes), bytes }];
  }));
  const folder = {
    id: identity.folderId, mimeType: 'application/vnd.google-apps.folder', shared: sharedFolder, trashed: false,
    ownedByMe: true, capabilities: { canAddChildren: true }, appProperties: { posBackup: marker },
  };
  const calls = [];
  const sessions = new Map();
  let reserved;
  let hideNewFromListing = false;
  let exports = 0;
  let concurrentLookups = 0;
  const bothLookups = Promise.withResolvers();

  async function fetcher(url, options) {
    assert.equal(url.origin, 'https://www.googleapis.com');
    assert.equal(options.headers.Authorization, 'Bearer TEST-access-token');
    assert.equal(options.redirect, 'error');
    const id = url.pathname.split('/').at(-1);
    const file = files.get(id);
    if (id === identity.folderId) return Response.json(folder);
    if (id === 'generateIds') {
      calls.push('generate');
      return Response.json({ ids: ['TEST-new'] });
    }
    if (url.pathname.startsWith('/upload/')) {
      assert.equal(url.searchParams.get('uploadType'), 'resumable');
      if (options.method === 'POST') {
        const metadata = JSON.parse(options.body);
        assert.deepEqual(metadata.parents, [identity.folderId]);
        assert.equal(metadata.appProperties.posBackupArchive, marker);
        assert.equal(options.headers['X-Upload-Content-Type'], 'application/octet-stream');
        const session = `TEST-session-${sessions.size}`;
        sessions.set(session, { metadata, size: Number(options.headers['X-Upload-Content-Length']) });
        return new Response(null, { headers: {
          Location: `${sessionOrigin}/upload/drive/v3/files?uploadType=resumable&upload_id=${session}`,
        } });
      }
      assert.equal(options.method, 'PUT');
      calls.push('upload');
      const { metadata, size } = sessions.get(url.searchParams.get('upload_id'));
      assert.equal(Number(options.headers['Content-Length']), size);
      const bytes = Buffer.from(await new Response(ReadableStream.from(options.body)).arrayBuffer());
      assert.equal(bytes.length, size);
      if (interrupted) {
        interrupted = false;
        return new Response(null, { status: 308, headers: { Range: 'bytes=0-262143' } });
      }
      if (files.has(metadata.id)) return new Response(null, { status: 409 });
      files.set(metadata.id, { ...archiveMeta, ...metadata, bytes });
      if (loseResponse) {
        loseResponse = false;
        hideNewFromListing = true;
        throw new Error('TEST respuesta perdida');
      }
      return Response.json(files.get(metadata.id));
    }
    if (id === 'files') {
      assert.match(url.searchParams.get('q'), /TEST-folder.*posBackupArchive/);
      const active = [...files.values()].filter((item) => !item.trashed && !(hideNewFromListing && item.id === 'TEST-new'));
      hideNewFromListing = false;
      return url.searchParams.has('pageToken')
        ? Response.json({ files: active.slice(10) })
        : Response.json({ files: active.slice(0, 10), nextPageToken: 'TEST-next' });
    }
    if (!file) {
      if (overlap && id === 'TEST-new') {
        if (++concurrentLookups === 2) bothLookups.resolve();
        await bothLookups.promise;
      }
      return new Response(null, { status: 404 });
    }
    if (url.searchParams.get('alt') === 'media') {
      calls.push('download');
      return new Response(corrupt ? 'TEST-corrupt' : file.bytes);
    }
    if (options.method === 'PATCH') {
      calls.push(`trash:${id}`);
      assert.deepEqual(JSON.parse(options.body), { trashed: true });
      file.trashed = true;
    }
    return Response.json(file);
  }

  function run() {
    return runConnectedBackup({ ...settings, shopId: identity.shopId }, {
      fetcher,
      store: {
        async connection(shopId) {
          assert.equal(shopId, identity.shopId);
          return { ...identity, encryptedToken: 'TEST-encrypted-token' };
        },
        async reserveFileId(key, generate) {
          assert.deepEqual(key, { ...identity, date: '2026-12-04' });
          reserved ??= generate();
          return reserved;
        },
      },
      authorization: {
        async refresh(credential) {
          assert.deepEqual(credential, { shopId: identity.shopId, encryptedToken: 'TEST-encrypted-token' });
          return 'TEST-access-token';
        },
      },
      archive: (path) => writeFile(path, archiveBytes ?? `TEST-encrypted-${++exports}`),
    });
  }
  return { files, calls, run };
}

test('verifica por descarga el respaldo de Drive y manda a papelera solo la copia más antigua', async () => {
  const drive = fixture();
  const name = nameFor('2026-12-04', 'TEST-encrypted-1');
  assert.equal(await drive.run(), name);
  assert.equal(await drive.run(), name);
  assert.deepEqual(drive.calls, ['generate', 'upload', 'download', 'trash:TEST-old-29', 'download']);
  assert.equal(drive.files.get('TEST-old-29').trashed, true);
});

test('una respuesta perdida recupera el mismo archivo sin publicar otra copia', async () => {
  const drive = fixture({ loseResponse: true });
  await assert.rejects(drive.run(), /No se pudo verificar/);
  assert.equal(drive.files.size, 31);
  assert.equal(await drive.run(), nameFor('2026-12-04', 'TEST-encrypted-1'));
  assert.equal(drive.calls.filter((call) => call === 'upload').length, 1);
});

test('dos ejecuciones con la misma reserva conservan el archivo que llegó primero', { timeout: 10_000 }, async () => {
  const drive = fixture({ previousCopies: 0, overlap: true });
  const [first, second] = await Promise.all([drive.run(), drive.run()]);
  assert.equal(first, second);
  assert.equal(drive.files.size, 1);
  assert.equal(drive.calls.filter((call) => call === 'generate').length, 1);
  assert.equal(drive.calls.filter((call) => call === 'upload').length, 2);
});

test('una descarga corrupta nunca activa la retención', async () => {
  const drive = fixture({ corrupt: true });
  await assert.rejects(drive.run(), /no coincide/);
  assert.equal([...drive.files.values()].filter((file) => file.trashed).length, 0);
});

test('una carpeta que se volvió pública impide leer el listado y subir copias', async () => {
  const drive = fixture({ sharedFolder: true });
  await assert.rejects(drive.run(), { code: 'folder_unusable' });
  assert.deepEqual(drive.calls, []);
});

test('sin una conexión del negocio el proceso no accede a Google ni exporta', async () => {
  for (const connection of [null, { ...identity, shopId: 'TEST-another-shop' }]) {
    await assert.rejects(runConnectedBackup({ ...settings, shopId: identity.shopId }, {
      store: { connection: async () => connection },
      authorization: { refresh: () => assert.fail() },
      archive: () => assert.fail(),
    }), { code: 'not_connected' });
  }
});

test('una copia de más de 5 MB se verifica después de una transferencia interrumpida', async () => {
  const bytes = Buffer.alloc(6_000_001, 0xa4);
  const drive = fixture({ archiveBytes: bytes, interrupted: true });
  await assert.rejects(drive.run(), /No se pudo verificar/);
  assert.ok(drive.calls.every((call) => !call.startsWith('trash:')));
  assert.equal(await drive.run(), nameFor('2026-12-04', bytes));
  assert.deepEqual(drive.files.get('TEST-new').bytes, bytes);
  assert.deepEqual(drive.calls, ['generate', 'upload', 'upload', 'download', 'trash:TEST-old-29']);
});

test('rechaza una dirección de transferencia fuera de Drive antes de enviar el archivo', async () => {
  const drive = fixture({ sessionOrigin: 'https://example.test' });
  await assert.rejects(drive.run(), /No se pudo verificar/);
  assert.deepEqual(drive.calls, ['generate']);
});
