import { DriveAuthorizationError } from './googleDriveAuthorization.mjs';

export function createDriveFolderConnection({ credentials, authorization, folder }) {
  return {
    status: credentials.status,
    async prepare(identity) {
      const encryptedToken = await credentials.loadPending(identity);
      if (!encryptedToken) return credentials.status(identity);
      const accessToken = await authorization.refresh({ shopId: identity.shopId, encryptedToken });
      const destination = await folder.ensure({ ...identity, accessToken });
      if (!await credentials.activate({ ...identity, ...destination, encryptedToken })) {
        throw new DriveAuthorizationError('invalid_attempt', 'Otro permiso reemplazó la conexión. Volvé a cargar Respaldos.');
      }
      return 'ready';
    },
  };
}
