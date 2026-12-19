import { createClient } from '@supabase/supabase-js';
import { createGoogleDriveAuthorization, DriveAuthorizationError } from '../server/backups/googleDriveAuthorization.mjs';
import { createSupabaseDriveBackupStore, runConnectedBackup } from '../server/backups/driveBackupWorker.mjs';

try {
  const env = process.env;
  const store = createSupabaseDriveBackupStore(createClient(env.POS_SUPABASE_URL, env.POS_SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  }));
  const authorization = createGoogleDriveAuthorization({
    clientId: env.POS_DRIVE_CLIENT_ID,
    clientSecret: env.POS_DRIVE_CLIENT_SECRET,
    redirectUri: new URL('/api/backup-drive', env.POS_WEB_ORIGIN).href,
    encryptionKey: Buffer.from(env.POS_DRIVE_TOKEN_KEY ?? '', 'base64url'),
  });
  const name = await runConnectedBackup({
    shopId: env.POS_BACKUP_SHOP_ID, service: env.POS_BACKUP_PG_SERVICE, recipient: env.POS_BACKUP_AGE_RECIPIENT,
  }, { store, authorization });
  console.log(`Copia verificada en Drive: ${name}`);
} catch (error) {
  console.error(error instanceof DriveAuthorizationError ? error.message : 'Falló el respaldo. Revisá la configuración del servicio.');
  process.exitCode = 1;
}
