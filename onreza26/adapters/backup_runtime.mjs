import {DriveBinaryStore} from './drive_binary.mjs';
import {driveOAuthVault,vaultDriveCredential} from './drive_oauth_vault.mjs';
import {BackupService} from './backup_service.mjs';
import {BackupLedger,DriveBackupStorage} from './backup_storage.mjs';
import {secret,fail} from '../core/security.mjs';

export function backupConfig(env) {
 if(env.P22_ENVIRONMENT!=='staging' || env.P22_BACKUP!=='enabled') fail('BACKUP_STAGING_CONFIG');
 const key=secret(env.P22_BACKUP_ENCRYPTION_KEY);
 const ledger=new BackupLedger(env.P22_BACKUP_LEDGER_DIR,secret(env.P22_BACKUP_LEDGER_KEY));
 if(key.equals(ledger.key)) fail('BACKUP_DISTINCT_KEYS_REQUIRED');
 return {key,ledger};
}

// Ordinary product media uses the existing vault, not archive or ledger keys.
// Keep the full backup adapter unchanged for stage 2.
export function createStagingMediaConfig(env,{pool}) {
 if(env.P22_ENVIRONMENT!=='staging')fail('STAGING_MEDIA_CONFIG');
 const key=secret(env.P22_DRIVE_VAULT_KEY),folderId=env.P22_DRIVE_PROBE_FOLDER_ID,
  clientId=env.P22_DRIVE_CLIENT_ID,clientSecret=env.P22_DRIVE_CLIENT_SECRET;
 if(!folderId||!/^48133443133-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId??'')||
    clientId===env.P22_GOOGLE_WEB_AUDIENCE||!clientSecret)fail('STAGING_MEDIA_CONFIG');
 const vault=driveOAuthVault({pool,key,clientId,folderId});
 let pending;
 const sourceStore=()=>pending??=vaultDriveCredential(vault,{clientId,clientSecret})
  .then(credentials=>new DriveBinaryStore({folderId,...credentials}))
  .catch(error=>{pending=undefined;throw error;});
 return {sourceStore};
}

// Shared configuration for legacy backup and the exclusive R1 composition.
// Storage methods retain the existing DriveBinaryStore folder/ACL checks.
export function createStagingBackupConfig(env,{pool,budget}) {
 const {key,ledger}=backupConfig(env);
 const vaultKey=secret(env.P22_DRIVE_VAULT_KEY);
 if(key.equals(vaultKey)||ledger.key.equals(vaultKey)) fail('BACKUP_DISTINCT_KEYS_REQUIRED');
 const folderId=env.P22_DRIVE_PROBE_FOLDER_ID, clientId=env.P22_DRIVE_CLIENT_ID,
  backupFolder=env.P22_BACKUP_PRIVATE_FOLDER_ID, clientSecret=env.P22_DRIVE_CLIENT_SECRET;
 if(!folderId || !backupFolder || folderId===backupFolder ||
    !/^48133443133-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId??'') ||
    clientId===env.P22_GOOGLE_WEB_AUDIENCE || !clientSecret) fail('BACKUP_DRIVE_CONFIG');
 const vault=driveOAuthVault({pool,key:vaultKey,clientId,folderId});
 // Lazy, unused by health or idle runtime. The first necessary Drive operation
 // loads the current vault grant and begins with a fresh refresh exchange.
 let pending;
 function stores() {
  return pending??=vaultDriveCredential(vault,{clientId,clientSecret}).then(credentials=>({
   source:new DriveBinaryStore({folderId,...credentials}),
   destination:new DriveBackupStorage(new DriveBinaryStore({folderId:backupFolder,...credentials})),
  })).catch(error=>{pending=undefined;throw error;});
 }
 return {key,ledger,budget,sourceStore:async()=> (await stores()).source,storage:{
  privateVerified:true,
  capacity:async()=> (await stores()).destination.capacity(),
  reserve:async()=> (await stores()).destination.reserve(),
  put:async (...args)=> (await stores()).destination.put(...args),
  read:async (...args)=> (await stores()).destination.read(...args),
 },mediaStore:{readRange:async (...args)=> (await stores()).source.readRange(...args)}};
}

export function createStagingBackup(env,{pool,repository,budget}) {
 return new BackupService({repository,...createStagingBackupConfig(env,{pool,budget})});
}
