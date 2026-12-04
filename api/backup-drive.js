import { createClient } from '@supabase/supabase-js';
import { createDriveConnectionEndpoint, driveUnavailable } from '../server/backups/driveConnectionEndpoint.mjs';
import { createGoogleDriveAuthorization, DriveAuthorizationError } from '../server/backups/googleDriveAuthorization.mjs';
import { createSupabaseDriveAuthorizationStore } from '../server/backups/supabaseDriveAuthorizationStore.mjs';

const auth = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };

function configureEndpoint(env) {
  const origin = env.POS_WEB_ORIGIN;
  const shopId = env.POS_BACKUP_SHOP_ID;
  const home = new URL(origin);
  if (home.protocol !== 'https:' || home.origin !== origin || !/^[\w-]{1,100}$/.test(shopId ?? '')) {
    throw new TypeError('Configuración de respaldos inválida.');
  }
  const authClient = createClient(env.POS_SUPABASE_URL, env.POS_SUPABASE_PUBLISHABLE_KEY, { auth });
  const serverClient = createClient(env.POS_SUPABASE_URL, env.POS_SUPABASE_SECRET_KEY, { auth });
  const authorization = createGoogleDriveAuthorization({
    clientId: env.POS_DRIVE_CLIENT_ID,
    clientSecret: env.POS_DRIVE_CLIENT_SECRET,
    redirectUri: new URL('/api/backup-drive', origin).href,
    encryptionKey: Buffer.from(env.POS_DRIVE_TOKEN_KEY ?? '', 'base64url'),
    ...createSupabaseDriveAuthorizationStore(serverClient),
  });
  return createDriveConnectionEndpoint({
    origin, shopId, authorization,
    async verifyActor(token) {
      const { data, error } = await authClient.auth.getUser(token);
      if (error && ![400, 401, 403].includes(error.status)) {
        throw new DriveAuthorizationError('unavailable', 'No se pudo comprobar la sesión de Caja.');
      }
      return error ? null : data.user?.id;
    },
  });
}

let endpoint;

async function handle(request) {
  try {
    endpoint ??= configureEndpoint(process.env);
    return await endpoint(request);
  } catch {
    return driveUnavailable();
  }
}

export async function GET(request) {
  return handle(request);
}

export async function POST(request) {
  return handle(request);
}
