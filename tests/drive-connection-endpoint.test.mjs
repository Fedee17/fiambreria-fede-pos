import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDriveConnectionEndpoint } from '../server/backups/driveConnectionEndpoint.mjs';
import { DriveAuthorizationError } from '../server/backups/googleDriveAuthorization.mjs';
import { takeDriveCallback } from '../src/web/driveConnection.js';

const origin = 'https://pos.example.test';
const endpoint = `${origin}/api/backup-drive`;
const state = 'a'.repeat(43);

function setup() {
  const calls = [];
  const handler = createDriveConnectionEndpoint({
    origin, shopId: 'TEST-POS',
    verifyActor: async (token) => ({ 'TEST-MANAGER': 'TEST-MANAGER-ID', 'TEST-CASHIER': 'TEST-CASHIER-ID' })[token],
    authorization: {
      async start(actor) {
        if (actor.actorId === 'TEST-CASHIER-ID') throw new DriveAuthorizationError('forbidden', 'private');
        calls.push(['start', actor]);
        return 'https://accounts.google.com/o/oauth2/v2/auth';
      },
      async complete(attempt) {
        calls.push(['complete', attempt]);
        if (attempt.error) throw new DriveAuthorizationError('not_granted', 'private');
      },
    },
    folderConnection: {
      async status(actor) {
        calls.push(['status', actor]);
        return 'pending_folder';
      },
      async prepare(actor) {
        calls.push(['prepare', actor]);
        return 'ready';
      },
    },
  });
  function post(body, overrides) {
    return handler(new Request(endpoint, {
      method: 'POST', headers: {
        Origin: origin, 'Content-Type': 'application/json', Authorization: 'Bearer TEST-MANAGER', ...overrides,
      }, body: JSON.stringify(body),
    }));
  }
  return { handler, post, calls };
}

test('Drive only starts with a valid management identity and server-supplied business', async () => {
  const { post, calls } = setup();
  const fields = { action: 'start', actorId: 'TEST-OVERRIDE', shopId: 'TEST-WRONG' };
  assert.equal((await post(fields, { Origin: 'https://different.example.test' })).status, 403);
  assert.equal((await post(fields, { Authorization: '' })).status, 401);
  assert.equal((await post(fields, { Authorization: 'Bearer TEST-EXPIRED' })).status, 401);
  const denied = await post(fields, { Authorization: 'Bearer TEST-CASHIER' });
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: 'forbidden' });
  assert.equal((await post(fields, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal(calls.length, 0);
  const response = await post(fields);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { url: 'https://accounts.google.com/o/oauth2/v2/auth' });
  assert.deepEqual(calls, [['start', { shopId: 'TEST-POS', actorId: 'TEST-MANAGER-ID' }]]);
});

test('Google return stays in the fragment until the POS submits it with verified identity', async () => {
  const { handler, post, calls } = setup();
  const redirect = await handler(new Request(`${endpoint}?state=${state}&code=TEST-CODE&location=https://wrong.test`));
  assert.equal(redirect.status, 303);
  assert.equal(redirect.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(redirect.headers.get('cache-control'), 'no-store');
  const location = new URL(redirect.headers.get('location'));
  assert.equal(location.origin + location.pathname + location.search, `${origin}/caja/`);
  let scrubbed;
  const callback = takeDriveCallback({ location, history: { replaceState(_state, _unused, value) { scrubbed = value; } } });
  assert.deepEqual(callback, { state, code: 'TEST-CODE', error: null });
  assert.equal(scrubbed, '/caja/');
  assert.equal(calls.length, 0);
  const accepted = await post({ action: 'complete', ...callback });
  assert.deepEqual(await accepted.json(), { status: 'pending_folder' });
  assert.deepEqual(calls, [['complete', { shopId: 'TEST-POS', actorId: 'TEST-MANAGER-ID', state, code: 'TEST-CODE' }]]);
});

test('denied and malformed Drive returns do not expose raw errors or store a connection', async () => {
  const { handler, post, calls } = setup();
  const redirect = await handler(new Request(`${endpoint}?state=${state}&error=access_denied&error_description=TEST-PRIVATE`));
  assert.equal(new URL(redirect.headers.get('location')).hash, `#drive=callback&state=${state}&error=not_granted`);
  assert.equal((await post({ action: 'complete', state: 'wrong', code: 'TEST-CODE' })).status, 400);
  assert.equal((await post({ action: 'complete', state, code: 'a'.repeat(2049) })).status, 400);
  assert.equal(calls.length, 0);
  const denied = await post({ action: 'complete', state, error: 'access_denied' });
  assert.equal(denied.status, 422);
  assert.deepEqual(await denied.json(), { error: 'not_granted' });
});

test('folder preparation and status use the verified identity and return only the connection state', async () => {
  const { post, calls } = setup();
  const fields = { actorId: 'TEST-OVERRIDE', shopId: 'TEST-OTHER-SHOP', folderId: 'TEST-OTHER-FOLDER' };
  assert.deepEqual(await (await post({ action: 'status', ...fields })).json(), { status: 'pending_folder' });
  assert.deepEqual(await (await post({ action: 'prepare', ...fields })).json(), { status: 'ready' });
  const identity = { actorId: 'TEST-MANAGER-ID', shopId: 'TEST-POS' };
  assert.deepEqual(calls, [['status', identity], ['prepare', identity]]);
});
