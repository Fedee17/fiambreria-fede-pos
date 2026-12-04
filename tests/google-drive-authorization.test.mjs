import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createGoogleDriveAuthorization } from '../server/backups/googleDriveAuthorization.mjs';

const scope = 'https://www.googleapis.com/auth/drive.file';
const owner = { shopId: 'TEST-SHOP', actorId: 'TEST-OWNER' };
const valid = { access_token: 'TEST-ACCESS', token_type: 'Bearer', refresh_token: 'TEST-REFRESH', scope };
const hash = (value) => createHash('sha256').update(value).digest('base64url');

function fixture(reply = () => Response.json(valid)) {
  const pending = new Map();
  const saved = [];
  const requests = [];
  let time = 0;
  const authorization = createGoogleDriveAuthorization({
    clientId: 'TEST-APP', clientSecret: 'TEST-SECRET', redirectUri: 'https://pos.example.test/google/callback',
    encryptionKey: Buffer.alloc(32, 42),
    now: () => time,
    attempts: {
      create: async (attempt) => pending.set(attempt.stateDigest, attempt),
      consume: async ({ stateDigest, shopId, actorId, now }) => {
        const attempt = pending.get(stateDigest);
        if (!attempt || attempt.shopId !== shopId || attempt.actorId !== actorId || now >= attempt.expiresAt) return;
        pending.delete(stateDigest);
        return attempt;
      },
    },
    credentials: { savePending: async (record) => saved.push(record) },
    fetcher: async (url, request) => {
      requests.push({ url, ...request });
      return reply();
    },
  });
  const begin = async () => new URL(await authorization.start(owner)).searchParams;
  return { authorization, pending, saved, requests, begin, expire: () => { time = 10 * 60 * 1000; } };
}

test('pide acceso limitado y continuo y guarda la autorización bajo el negocio de la sesión', async () => {
  const { authorization, begin, pending, requests, saved } = fixture();
  const params = await begin();
  const state = params.get('state');
  const { verifier } = pending.get(hash(state));
  assert.equal(params.get('scope'), scope);
  assert.equal(params.get('access_type'), 'offline');
  assert.equal(params.get('code_challenge_method'), 'S256');
  assert.equal(params.get('code_challenge'), hash(verifier));
  assert.equal(params.has('client_secret'), false);
  assert.equal(pending.has(state), false);

  assert.equal(await authorization.complete({ ...owner, state, code: 'TEST-CODE' }), undefined);
  assert.equal(requests[0].url, 'https://oauth2.googleapis.com/token');
  assert.equal(requests[0].body.get('code_verifier'), verifier);
  assert.equal(requests[0].body.get('grant_type'), 'authorization_code');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].shopId, owner.shopId);
  assert.equal(saved[0].actorId, owner.actorId);
  assert.deepEqual(Object.keys(saved[0]), ['shopId', 'actorId', 'encryptedToken']);
  assert.match(saved[0].encryptedToken, /^v1\.[\w-]+$/);
  assert.equal(saved[0].encryptedToken.includes('TEST-REFRESH'), false);
});

test('un intento ajeno, un segundo callback o un intento vencido no intercambian el código', async () => {
  const { authorization, begin, requests, expire } = fixture();
  const state = (await begin()).get('state');
  const callback = { ...owner, state, code: 'TEST-CODE' };
  await assert.rejects(authorization.complete({ ...callback, shopId: 'TEST-OTHER-SHOP' }), { code: 'invalid_attempt' });
  await assert.rejects(authorization.complete({ ...callback, actorId: 'TEST-OTHER-OWNER' }), { code: 'invalid_attempt' });
  const outcomes = await Promise.allSettled([authorization.complete(callback), authorization.complete(callback)]);
  assert.equal(outcomes.filter(({ status }) => status === 'fulfilled').length, 1);
  assert.equal(outcomes.find(({ status }) => status === 'rejected').reason.code, 'invalid_attempt');
  const expired = (await begin()).get('state');
  expire();
  await assert.rejects(authorization.complete({ ...callback, state: expired }), { code: 'invalid_attempt' });
  assert.equal(requests.length, 1);
});

test('el acceso denegado o parcial no reemplaza una conexión guardada', async () => {
  const { authorization, begin, requests, saved } = fixture(() => Response.json({ ...valid, scope: 'openid' }));
  const rejected = (await begin()).get('state');
  await assert.rejects(authorization.complete({ ...owner, state: rejected, error: 'access_denied' }), { code: 'not_granted' });
  assert.equal(requests.length, 0);
  const partial = (await begin()).get('state');
  await assert.rejects(authorization.complete({ ...owner, state: partial, code: 'TEST-CODE' }), { code: 'not_granted' });
  assert.deepEqual(saved, []);
});

test('renueva el acceso sin navegador y distingue revocación de una caída temporal', async () => {
  const good = fixture();
  await good.authorization.complete({ ...owner, state: (await good.begin()).get('state'), code: 'TEST-CODE' });
  const stored = good.saved[0];
  assert.equal(await good.authorization.refresh(stored), 'TEST-ACCESS');
  assert.equal(good.requests[1].body.get('grant_type'), 'refresh_token');
  assert.equal(good.requests[1].body.get('refresh_token'), 'TEST-REFRESH');
  await assert.rejects(good.authorization.refresh({ ...stored, shopId: 'TEST-OTHER-SHOP' }), { code: 'reconnect' });
  const token = Buffer.from(stored.encryptedToken.slice(3), 'base64url');
  token[token.length - 1] ^= 1;
  await assert.rejects(good.authorization.refresh({ ...stored, encryptedToken: `v1.${token.toString('base64url')}` }), { code: 'reconnect' });
  assert.equal(good.requests.length, 2);
  const revoked = fixture(() => Response.json({ error: 'invalid_grant', error_description: 'TEST-PRIVATE' }, { status: 400 }));
  await assert.rejects(revoked.authorization.refresh(stored), { code: 'reconnect', message: 'Volvé a conectar Google Drive.' });
  const down = fixture(() => { throw new Error('TEST-PRIVATE'); });
  await assert.rejects(down.authorization.refresh(stored), { code: 'unavailable' });
});
