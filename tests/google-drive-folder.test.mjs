import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGoogleDriveFolder } from '../server/backups/googleDriveFolder.mjs';

function setup({ loseCreateResponse = false } = {}) {
  const rows = new Map();
  const folders = new Map();
  const created = [];
  let generated = 0;
  const key = ({ shopId, accountKey }) => `${shopId}/${accountKey}`;
  const reservations = {
    async find(identity) { return rows.get(key(identity)); },
    async reserve(identity) {
      const id = key(identity);
      if (!rows.has(id)) rows.set(id, identity.candidate);
      return rows.get(id);
    },
  };
  const report = Response.json;
  const fetcher = async (url, options) => {
    assert.equal(url.origin, 'https://www.googleapis.com');
    assert.equal(options.redirect, 'error');
    if (options.headers.Authorization === 'Bearer TEST-REVOKED') return report({}, { status: 401 });
    if (url.pathname.endsWith('/about')) {
      assert.equal(url.searchParams.get('fields'), 'user(permissionId)');
      return report({ user: { permissionId: options.headers.Authorization === 'Bearer TEST-ACCOUNT' ? 'TEST-PERMISSION-A' : 'TEST-PERMISSION-B' } });
    }
    if (url.pathname.endsWith('/generateIds')) return report({ ids: [`TEST-FOLDER-${++generated}`] });
    if (options.method === 'POST') {
      const metadata = JSON.parse(options.body);
      assert.ok([...rows.values()].includes(metadata.id));
      if (folders.has(metadata.id)) return report({}, { status: 409 });
      const folder = {
        ...metadata, ownedByMe: true, shared: false, trashed: false, capabilities: { canAddChildren: true },
      };
      folders.set(metadata.id, folder);
      created.push(metadata.id);
      if (loseCreateResponse && created.length === 1) throw new Error('TEST-TIMEOUT');
      return report(folder);
    }
    const folder = folders.get(url.pathname.split('/').at(-1));
    return folder ? report(folder) : report({}, { status: 404 });
  };
  return { folders, created, rows, google: createGoogleDriveFolder({ reservations, fetcher }) };
}

const request = { shopId: 'TEST-SHOP', actorId: 'TEST-ACTOR', accessToken: 'TEST-ACCOUNT' };

test('dos confirmaciones concurrentes y un reintento reutilizan la misma carpeta privada', async () => {
  const { google, created, rows } = setup();
  const [first, second] = await Promise.all([google.ensure(request), google.ensure(request)]);
  assert.deepEqual(first, second);
  assert.deepEqual(await google.ensure(request), first);
  assert.deepEqual(created, [first.folderId]);
  assert.equal(rows.size, 1);
});

test('si se pierde la respuesta de creación, Drive recupera el mismo ID reservado', async () => {
  const { google, created } = setup({ loseCreateResponse: true });
  await assert.rejects(google.ensure(request), { code: 'unavailable' });
  const result = await google.ensure(request);
  assert.deepEqual(created, [result.folderId]);
});

test('cada negocio y cuenta tiene su carpeta y solo se acepta un destino propio y privado', async () => {
  const { google, folders, created } = setup();
  const original = await google.ensure(request);
  const otherShop = await google.ensure({ ...request, shopId: 'TEST-OTHER-SHOP' });
  const otherAccount = await google.ensure({ ...request, accessToken: 'TEST-OTHER-ACCOUNT' });
  assert.equal(new Set([original.folderId, otherShop.folderId, otherAccount.folderId]).size, 3);
  assert.equal(original.accountKey, otherShop.accountKey);
  assert.notEqual(original.accountKey, otherAccount.accountKey);
  await assert.rejects(google.ensure({ ...request, accessToken: 'TEST-REVOKED' }), { code: 'reconnect' });

  const folder = folders.get(original.folderId);
  for (const changes of [{ shared: true }, { trashed: true }, { ownedByMe: false }, { appProperties: {} }]) {
    folders.set(original.folderId, { ...folder, ...changes });
    await assert.rejects(google.ensure(request), { code: 'folder_unusable' });
  }
  assert.equal(created.length, 3);
});
