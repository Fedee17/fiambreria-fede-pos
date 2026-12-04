import { DriveAuthorizationError } from './googleDriveAuthorization.mjs';

const headers = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
};
const statuses = new Map([
  ['unauthenticated', 401], ['forbidden', 403], ['invalid_attempt', 409],
  ['not_granted', 422], ['reconnect', 409], ['unavailable', 503],
]);

function json(body, status = 200, extraHeaders) {
  return Response.json(body, { status, headers: { ...headers, ...extraHeaders } });
}

export function driveUnavailable() {
  return json({ error: 'unavailable' }, 503);
}

function callbackData(fields) {
  const { state, code, error } = fields ?? {};
  if (typeof state !== 'string' || !/^[\w-]{43}$/.test(state)) return null;
  if (typeof error === 'string' && error) return { state, error: 'not_granted' };
  if (typeof code !== 'string' || !code || code.length > 2048) return null;
  return { state, code };
}

export function createDriveConnectionEndpoint({ origin, shopId, verifyActor, authorization }) {
  return async function handleDriveConnection(request) {
    if (request.method === 'GET') {
      const query = new URL(request.url).searchParams;
      const returned = callbackData(Object.fromEntries(query));
      const redirect = new URL('/caja/', origin);
      redirect.hash = new URLSearchParams({ drive: 'callback', ...returned });
      return new Response(null, { status: 303, headers: { ...headers, Location: redirect.href } });
    }
    if (request.method !== 'POST') return json({ error: 'method' }, 405, { Allow: 'GET, POST' });
    if (request.headers.get('Origin') !== origin) return json({ error: 'forbidden' }, 403);
    if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return json({ error: 'invalid_request' }, 415);
    }
    const token = /^Bearer ([^\s,]+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
    if (!token || token.length > 8192) return json({ error: 'unauthenticated' }, 401);

    try {
      const fields = await request.json().catch(() => null);
      const returned = fields?.action === 'complete' ? callbackData(fields) : null;
      if (fields?.action !== 'start' && !returned) return json({ error: 'invalid_attempt' }, 400);
      const actorId = await verifyActor(token);
      if (!actorId) return json({ error: 'unauthenticated' }, 401);
      if (returned) {
        await authorization.complete({ shopId, actorId, ...returned });
        return json({ status: 'pending_folder' });
      }
      const url = await authorization.start({ shopId, actorId });
      return json({ url });
    } catch (error) {
      const status = error instanceof DriveAuthorizationError && statuses.get(error.code);
      return status ? json({ error: error.code }, status) : driveUnavailable();
    }
  };
}
