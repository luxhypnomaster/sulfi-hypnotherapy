import {createCipheriv,createDecipheriv,createHash,randomBytes} from 'node:crypto';
import {fail} from '../core/security.mjs';
import {createDriveAccessToken} from './drive_oauth.mjs';

export function driveOAuthVault({pool,key,clientId,folderId}) {
 if (!Buffer.isBuffer(key) || key.length !== 32) fail('DRIVE_VAULT_KEY_REQUIRED');
 const aad = owner => Buffer.from(JSON.stringify(['p22-drive-v1',clientId,folderId,owner]));
 function encrypt({ownerPermissionId,refreshToken}) {
   if (!ownerPermissionId || typeof refreshToken !== 'string' ||
       !refreshToken || refreshToken.length > 4096) fail('DRIVE_VAULT_INVALID');
   const iv = randomBytes(12);
   const cipher = createCipheriv('aes-256-gcm',key,iv);
   cipher.setAAD(aad(ownerPermissionId));
   const bytes = Buffer.concat([cipher.update(refreshToken,'utf8'),cipher.final()]);
   return Buffer.concat([iv,cipher.getAuthTag(),bytes]).toString('base64url');
 }
 async function readRow() {
  const result=await pool.query(
   'SELECT owner_permission_id,encrypted_refresh_token FROM p22_stage26.drive_oauth_vault WHERE client_id=$1 AND folder_id=$2',
   [clientId,folderId],
  );
  return result.rows[0];
 }
 async function rotationRow(ownerPermissionId, expected) {
  if (!/^[a-f0-9]{64}$/.test(expected ?? '')) fail('DRIVE_VAULT_ROTATION_CONFIG');
  const row=await readRow();
  if (!row || row.owner_permission_id!==ownerPermissionId ||
      createHash('sha256').update(row.encrypted_refresh_token).digest('hex')!==expected) {
   fail('DRIVE_VAULT_ROTATION_STALE',409);
  }
  return row;
 }
 function decrypt(row) {
  try {
   const ownerPermissionId = row.owner_permission_id;
   const bytes = Buffer.from(row.encrypted_refresh_token,'base64url');
   const cipher = createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
   cipher.setAAD(aad(ownerPermissionId));
   cipher.setAuthTag(bytes.subarray(12,28));
   const refreshToken = Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString('utf8');
   return {ownerPermissionId,refreshToken};
  } catch { fail('DRIVE_VAULT_INTEGRITY'); }
 }
 return {
  async save({ownerPermissionId,refreshToken}) {
   const encrypted=encrypt({ownerPermissionId,refreshToken});
   const result = await pool.query(
    'INSERT INTO p22_stage26.drive_oauth_vault(client_id,folder_id,owner_permission_id,encrypted_refresh_token) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
    [clientId,folderId,ownerPermissionId,encrypted],
   );
   if ((result.rowCount ?? result.affectedRows)!==1) fail('DRIVE_VAULT_ALREADY_CONFIGURED',409);
  },
  async rotationFingerprint() {
   const row=await readRow();
   return row && createHash('sha256').update(row.encrypted_refresh_token).digest('hex');
  },
  async checkRotation(ownerPermissionId,expected) {
   await rotationRow(ownerPermissionId,expected);
  },
  async replace({ownerPermissionId,refreshToken},expected) {
   const previous=await rotationRow(ownerPermissionId,expected);
   if (decrypt(previous).refreshToken===refreshToken) fail('DRIVE_ROTATION_REUSED_GRANT',409);
   const encrypted=encrypt({ownerPermissionId,refreshToken});
   const result=await pool.query(
    'UPDATE p22_stage26.drive_oauth_vault SET encrypted_refresh_token=$4 WHERE client_id=$1 AND folder_id=$2 AND owner_permission_id=$3 AND encrypted_refresh_token=$5',
    [clientId,folderId,ownerPermissionId,encrypted,previous.encrypted_refresh_token],
   );
   if ((result.rowCount ?? result.affectedRows)!==1) fail('DRIVE_VAULT_ROTATION_STALE',409);
  },
  async load() {
   const row=await readRow();
   if (!row) return null;
   return decrypt(row);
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
