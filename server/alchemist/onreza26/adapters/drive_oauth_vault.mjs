import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {fail} from '../core/security.mjs';
import {createDriveAccessToken} from './drive_oauth.mjs';

export function driveOAuthVault({pool,key,clientId,folderId}) {
 if (!Buffer.isBuffer(key) || key.length !== 32) fail('DRIVE_VAULT_KEY_REQUIRED');
 const aad = owner => Buffer.from(JSON.stringify(['p22-drive-v1',clientId,folderId,owner]));
 return {
  async save({ownerPermissionId,refreshToken}) {
   if (!ownerPermissionId || typeof refreshToken !== 'string' ||
       !refreshToken || refreshToken.length > 4096) fail('DRIVE_VAULT_INVALID');
   const iv = randomBytes(12);
   const cipher = createCipheriv('aes-256-gcm',key,iv);
   cipher.setAAD(aad(ownerPermissionId));
   const bytes = Buffer.concat([cipher.update(refreshToken,'utf8'),cipher.final()]);
   const encrypted = Buffer.concat([iv,cipher.getAuthTag(),bytes]).toString('base64url');
   const result = await pool.query(
    'INSERT INTO p22_stage26.drive_oauth_vault(client_id,folder_id,owner_permission_id,encrypted_refresh_token) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
    [clientId,folderId,ownerPermissionId,encrypted],
   );
   if ((result.rowCount ?? result.affectedRows)!==1) fail('DRIVE_VAULT_ALREADY_CONFIGURED',409);
  },
  async load() {
   const result = await pool.query(
    'SELECT owner_permission_id,encrypted_refresh_token FROM p22_stage26.drive_oauth_vault WHERE client_id=$1 AND folder_id=$2',
    [clientId,folderId],
   );
   const row = result.rows[0];
   if (!row) return null;
   try {
    const ownerPermissionId = row.owner_permission_id;
    const bytes = Buffer.from(row.encrypted_refresh_token,'base64url');
    const cipher = createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
    cipher.setAAD(aad(ownerPermissionId));
    cipher.setAuthTag(bytes.subarray(12,28));
    const refreshToken = Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString('utf8');
    return {ownerPermissionId,refreshToken};
   } catch { fail('DRIVE_VAULT_INTEGRITY'); }
  },
 };
}

export async function vaultDriveCredential(vault, {clientId,clientSecret}) {
 const grant = await vault.load();
 if (!grant) fail('DRIVE_AUTH_REQUIRED');
 return {
  ownerPermissionId:grant.ownerPermissionId,
  accessToken:createDriveAccessToken({clientId,clientSecret,refreshToken:grant.refreshToken}),
 };
}
