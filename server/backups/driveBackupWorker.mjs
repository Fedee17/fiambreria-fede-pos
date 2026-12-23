import { backupWebPos } from '../../scripts/backup-web-pos.mjs';
import { DriveAuthorizationError } from './googleDriveAuthorization.mjs';
import { createGoogleDriveBackupStorage } from './googleDriveBackupStorage.mjs';

export function createSupabaseDriveBackupStore(serverClient) {
  async function call(operation, args) {
    const { data, error } = await serverClient.rpc(operation, args);
    if (error?.code === '42501') {
      throw new DriveAuthorizationError('connection_changed', 'La conexión de respaldo cambió. Volvé a ejecutar la copia.');
    }
    if (error) throw new DriveAuthorizationError('unavailable', 'No se pudo consultar la conexión de respaldo.');
    return data;
  }

  return {
    connection: (shopId) => call('pos_drive_load_backup_connection', { p_shop_id: shopId }),
    async reserveFileId({ shopId, accountKey, folderId, date }, generate) {
      const fields = { p_shop_id: shopId, p_account_key: accountKey, p_folder_id: folderId, p_backup_date: date };
      const findOrSave = (candidate) => call('pos_drive_reserve_archive', { ...fields, p_candidate: candidate });
      return await findOrSave(null) ?? findOrSave(await generate());
    },
  };
}

export async function runConnectedBackup({ shopId, ...settings }, { store, authorization, fetcher, archive }) {
  if (!/^[\w-]{1,100}$/.test(shopId ?? '')) throw new TypeError('Configurá POS_BACKUP_SHOP_ID.');
  const connection = await store.connection(shopId);
  if (connection?.shopId !== shopId) {
    throw new DriveAuthorizationError('not_connected', 'Conectá Google Drive desde Respaldos antes de ejecutar una copia.');
  }
  const { accountKey, folderId, encryptedToken } = connection;
  const accessToken = await authorization.refresh({ shopId, encryptedToken });
  const storage = createGoogleDriveBackupStorage({
    shopId, accountKey, folderId, accessToken, reserveFileId: store.reserveFileId, fetcher,
  });
  return backupWebPos(settings, { storage, archive });
}
