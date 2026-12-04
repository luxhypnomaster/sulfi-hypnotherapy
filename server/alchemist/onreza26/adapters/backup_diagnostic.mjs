import {createHash,timingSafeEqual} from 'node:crypto';
import {secret,fail} from '../core/security.mjs';
import {createBackupDiagnosticControl} from '../core/backup_diagnostic_control.mjs';
import {driveOAuthVault,vaultDriveCredential} from './drive_oauth_vault.mjs';
import {DriveBinaryStore} from './drive_binary.mjs';

export function verifyBackupDiagnosticCapability(token,digest) {
 if(typeof token!=='string'||! /^[A-Za-z0-9_-]{43}$/.test(token)||typeof digest!=='string'||! /^[a-f0-9]{64}$/.test(digest))return false;
 return timingSafeEqual(createHash('sha256').update(token).digest(),Buffer.from(digest,'hex'));
}
export async function boundedBackupDiagnostic(fn,ms) {
 if(!Number.isSafeInteger(ms)||ms<=0||ms>45000)fail('BACKUP_DIAG_TIMEOUT');
 const controller=new AbortController();
 let timer;
 try {
  return await Promise.race([
   new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Object.assign(Error('BACKUP_DIAG_TIMEOUT'),{code:'BACKUP_DIAG_TIMEOUT'}));},ms);}),
   Promise.resolve().then(()=>fn(controller.signal))
  ]);
 } finally {clearTimeout(timer);controller.abort();}
}

// Only the existing Vault SELECT, scope-checked token refresh and fixed-folder
// metadata check are reachable. No save/replace, generateIds, upload, update,
// delete, list or arbitrary provider URL.
export function createBackupDiagnostic(env,{pool,request=fetch,credentialForVault=vaultDriveCredential,pins=null}={}) {
 if(!pool)return null;
 const assertDatabaseName=()=>{
  let name;
  try {const u=new URL(env.P22_STAGE26_DATABASE_URL);if(['postgres:','postgresql:'].includes(u.protocol))name=decodeURIComponent(u.pathname.slice(1));}catch{}
  if(name!=='protocol22_staging')fail('BACKUP_DIAG_DB_TARGET');
 };
 return createBackupDiagnosticControl(env,{
  pins,verifyCapability:verifyBackupDiagnosticCapability,runBounded:boundedBackupDiagnostic,
  inspect:async({folder,assertOpen,signal})=>{
   const guard=()=>{assertOpen();if(signal.aborted)fail('BACKUP_DIAG_TIMEOUT');};
   guard();assertDatabaseName();
   let row;
   try {row=(await pool.query({text:'SELECT current_database() AS database',query_timeout:5000})).rows[0];}
   catch {fail('BACKUP_DIAG_DB_UNAVAILABLE');}
   if(row?.database!=='protocol22_staging')fail('BACKUP_DIAG_DB_TARGET');
   guard();
   let key;
   try {key=secret(env.P22_DRIVE_VAULT_KEY);if(key.length!==32)fail('BACKUP_DIAG_VAULT_CONFIG');}
   catch {fail('BACKUP_DIAG_VAULT_CONFIG');}
   const clientId=env.P22_DRIVE_CLIENT_ID,folderId=env.P22_DRIVE_PROBE_FOLDER_ID;
   // Do not change the original temp binding or write to the vault.
   const readPool={query:async(text,values)=>{
    guard();
    if(text!=='SELECT owner_permission_id,encrypted_refresh_token FROM p22_stage26.drive_oauth_vault WHERE client_id=$1 AND folder_id=$2'||!Array.isArray(values)||values.length!==2||values[0]!==clientId||values[1]!==folderId)fail('BACKUP_DIAG_VAULT_CONFIG');
    try{return await pool.query({text,values,query_timeout:5000});}catch{fail('BACKUP_DIAG_DB_UNAVAILABLE');}
   }};
   const vault=driveOAuthVault({pool:readPool,key,clientId,folderId});
   const credentials=await credentialForVault(vault,{clientId,clientSecret:env.P22_DRIVE_CLIENT_SECRET});
   guard();
   // Existing OAuth helper enforces sole drive.file scope. Do not return token.
   const token=await credentials.accessToken();
   guard();
   const store=new DriveBinaryStore({folderId:folder,ownerPermissionId:credentials.ownerPermissionId,accessToken:async()=>{guard();return token;},
    request:async(url,options)=>{
     guard();
     const u=new URL(url);
     if(u.origin!=='https://www.googleapis.com'||u.pathname!=='/drive/v3/files/'+encodeURIComponent(folder)||!u.searchParams.has('fields')||[...u.searchParams.keys()].some(k=>k!=='fields')||(options.method??'GET')!=='GET'||options.body!==undefined)fail('BACKUP_DIAG_VAULT_CONFIG');
     return request(url,{...options,signal:AbortSignal.any([signal,options.signal])});
    }});
   await store.checkFolder();guard();
  }
 });
}
