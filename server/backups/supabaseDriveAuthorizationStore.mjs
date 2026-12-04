import { DriveAuthorizationError } from './googleDriveAuthorization.mjs';

export function createSupabaseDriveAuthorizationStore(serverClient) {
  async function call(operation, { shopId, actorId }, fields) {
    const { data, error } = await serverClient.rpc(operation, {
      p_shop_id: shopId, p_actor_id: actorId, ...fields,
    });
    if (error?.code === '42501') {
      throw new DriveAuthorizationError('forbidden', 'Hace falta permiso de gestión para conectar Drive.');
    }
    if (error) {
      throw new DriveAuthorizationError('unavailable', 'No se pudo guardar o consultar la conexión con Drive.');
    }
    return data;
  }

  return {
    reservations: {
      find: (identity) => call('pos_drive_reserve_folder', identity, {
        p_account_key: identity.accountKey, p_candidate: null,
      }),
      reserve: (identity) => call('pos_drive_reserve_folder', identity, {
        p_account_key: identity.accountKey, p_candidate: identity.candidate,
      }),
    },
    attempts: {
      async create(attempt) {
        await call('pos_drive_start_attempt', attempt, {
          p_state_digest: attempt.stateDigest, p_verifier: attempt.verifier,
        });
      },
      async consume(attempt) {
        const verifier = await call('pos_drive_consume_attempt', attempt, { p_state_digest: attempt.stateDigest });
        return typeof verifier === 'string' ? { verifier } : null;
      },
    },
    credentials: {
      status: (identity) => call('pos_drive_connection_state', identity),
      loadPending: (identity) => call('pos_drive_load_pending', identity),
      activate: (identity) => call('pos_drive_activate_folder', identity, {
        p_account_key: identity.accountKey, p_folder_id: identity.folderId, p_encrypted_token: identity.encryptedToken,
      }),
      async savePending(record) {
        await call('pos_drive_save_pending', record, { p_encrypted_token: record.encryptedToken });
      },
    },
  };
}
