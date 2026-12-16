// Ordinary hosted entry: only protected deployment values, no new service,
// owner OAuth, SQL grants, mocked proof or public config endpoint.
import {GoogleAuth,OAuth2Client} from 'google-auth-library';
import {isIP} from 'node:net';
import {createHash} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {verifyPackagedAttestationPaths,packagedAttestationPaths} from './attestation-runtime-paths.mjs';
import archive from '../../../experimental/backup22.cjs';
import {captureR1StartupEvidence} from '../../adapters/backup_postgres.mjs';
import {createStagingBackupConfig} from '../../adapters/backup_runtime.mjs';
import {parseOwnerSubjects} from '../../adapters/google_identity.mjs';
import {digest} from '../../core/contracts.mjs';
import {secret} from '../../core/security.mjs';
const fail=code=>{throw Error(code);};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const equal=(a,b)=>digest(a)===digest(b);
const hash=b=>createHash('sha256').update(b).digest('hex');
const folderId='1WwvrZWNmldIB6zQG67cVxdxH4B-_-_gc';
const documentId='1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4';
const readonlyScope='https://www.googleapis.com/auth/documents.readonly';
function json(env,k){
 try{const s=env[k];if(typeof s!=='string'||!s||s.length>131072)throw Error();return JSON.parse(s);}
 catch{fail('IAM_MVP_PROTECTED_CONFIG_REQUIRED');}
}
function validRef(r){
 return exact(r,['id','sha256','bytes','manifestHash'])&&id(r.id)&&sha(r.sha256)&&
  Number.isSafeInteger(r.bytes)&&r.bytes>0&&r.bytes<=64*1024*1024&&sha(r.manifestHash);
}
export function verifyReaderTokenInfo(info,readerSubject){
 if(!info||info.aud!==readerSubject||info.azp!==readerSubject||
  (Object.hasOwn(info,'sub')&&info.sub!==readerSubject)||
  (Object.hasOwn(info,'user_id')&&info.user_id!==readerSubject)||
  !Array.isArray(info.scopes)||info.scopes.length!==1||info.scopes[0]!==readonlyScope)
  fail('IAM_MVP_READER_SCOPE_DENIED');
}
export async function createHostedMvpBindings(env,{pool,expectedDatabase,direct=false}){
 const deferred=env.P22_BACKUP==='disabled';
 if((direct&&!deferred)||(!deferred&&env.P22_BACKUP!=='enabled'))fail('IAM_MVP_BACKUP_MODE_REQUIRED');
 const p=json(env,'P22_MVP_PROFILE_JSON');
 const common=['version','database','scope','epoch','audience','targetRef','readerSubject','buildPolicy','ratePolicies'];
 const withPaths=[...common,'javaPath','classpath'];
 const legacy=[...withPaths,'endpoint','machineSubject','machineAudience'];
 if(!(direct?(exact(p,common)||exact(p,withPaths)||exact(p,legacy)):exact(p,legacy))||
  p.version!==1||p.database!==expectedDatabase||!id(p.scope)||!id(p.epoch)||!id(p.audience)||
  !id(p.targetRef)||!id(p.readerSubject)||(!direct&&(!id(p.machineSubject)||p.readerSubject===p.machineSubject||
  typeof p.machineAudience!=='string'||!p.machineAudience||p.machineAudience.length>512||
  typeof p.endpoint!=='string'||!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(p.endpoint)))||
  (!direct&&(!isAbsolute(p.javaPath??'')||!isAbsolute(p.classpath??'')))||!deferred&&env.P22_BACKUP_PRIVATE_FOLDER_ID!==folderId)
  fail('IAM_MVP_PROTECTED_CONFIG_REQUIRED');
 const ownerSubjects=[...parseOwnerSubjects(env.P22_GOOGLE_OWNER_SUBJECTS)];
 if(ownerSubjects.length!==1||ownerSubjects.includes(p.readerSubject)||(!direct&&ownerSubjects.includes(p.machineSubject)))
  fail('IAM_MVP_DISTINCT_IDENTITY_REQUIRED');
 // Future update/recovery receipts are supplied only by the explicit
 // authenticated control-plane startup claim. Initial install has no archive.
 function validateReceipt(receipt){
 const now=Date.now();
 if(!exact(receipt,['version','targetRef','scope','epoch','folderId','backupId','reference','ledgerRef','readbackRef','rollbackRef','observedAt','validUntil'])||
  receipt.version!==1||receipt.targetRef!==p.targetRef||receipt.scope!==p.scope||receipt.epoch!==p.epoch||
  receipt.folderId!==folderId||!id(receipt.backupId)||!validRef(receipt.reference)||
  ![receipt.ledgerRef,receipt.readbackRef,receipt.rollbackRef].every(id)||
  !Number.isSafeInteger(receipt.observedAt)||receipt.observedAt>now||
  !Number.isSafeInteger(receipt.validUntil)||receipt.validUntil<=now)fail('IAM_MVP_BACKUP_RECEIPT_REQUIRED');
 return receipt;
 }
 // DIRECT uses the immutable packaged location, not a provider-specific absolute profile path.
 const paths=direct?packagedAttestationPaths():{javaPath:p.javaPath,classpath:p.classpath};
 await verifyPackagedAttestationPaths(paths);
 const readerCredentials=json(env,'P22_GAS7_READER_CREDENTIAL_JSON');
 const machineCredentials=direct?null:json(env,'P22_GAS7_WORKLOAD_CREDENTIAL_JSON');
 // Credentials are separately provisioned. Google must positively report the
 // exact reader subject and narrow token scope; no assumed scopes on refresh.
 if(readerCredentials?.type!=='service_account'||readerCredentials.subject!=null)
  fail('IAM_MVP_READER_SCOPE_DENIED');
 const reader=await new GoogleAuth({credentials:readerCredentials,scopes:[readonlyScope]}).getClient();
 if(reader.subject!=null)fail('IAM_MVP_READER_SCOPE_DENIED');
 const inspector=new OAuth2Client();
 async function readAccessToken(){
  const {token}=await reader.getAccessToken();
  if(typeof token!=='string'||!token)fail('IAM_MVP_READER_TOKEN_REQUIRED');
  const info=await inspector.getTokenInfo(token);
  verifyReaderTokenInfo(info,p.readerSubject);
  return token;
 }
 const workload=direct?null:await new GoogleAuth({credentials:machineCredentials}).getIdTokenClient(p.machineAudience);
 async function readCredential(){
  const token=await workload.idTokenProvider.fetchIdToken(p.machineAudience);
  const c=(await inspector.verifyIdToken({idToken:token,audience:p.machineAudience})).getPayload(),t=Math.floor(Date.now()/1000);
  if(!c||!['accounts.google.com','https://accounts.google.com'].includes(c.iss)||
   c.sub!==p.machineSubject||c.aud!==p.machineAudience||c.email_verified!==true||typeof c.email!=='string'||
   !Number.isSafeInteger(c.exp)||c.exp<=t||!Number.isSafeInteger(c.iat)||c.iat>t+60||c.exp<=c.iat||c.exp-c.iat>3700)
   fail('IAM_MVP_WORKLOAD_IDENTITY_DENIED');
  return token;
 }
 const config=deferred?null:createStagingBackupConfig(env,{pool});
 const sessionKey=secret(env.P22_IAM_R1_SESSION_KEY),rateKey=secret(env.P22_IAM_R1_RATE_KEY);
 const keys=[sessionKey,rateKey,secret(env.P22_DRIVE_VAULT_KEY),...(deferred?[]:[config.key,config.ledger.key])];
 if(keys.some((k,i)=>keys.slice(0,i).some(other=>other.equals(k))))fail('IAM_MVP_DISTINCT_KEYS_REQUIRED');
 // Same private destination, encrypted object format, ACL and byte-range
 // checks as D1-P. No write permission for the GAS7 reader.
 async function openReference(reference,backupId){
  if(!validRef(reference)||!id(backupId))fail('IAM_MVP_ARCHIVE_REFERENCE');
  const bytes=await config.storage.read(reference);
  if(bytes.length!==reference.bytes||hash(bytes)!==reference.sha256)fail('IAM_MVP_ARCHIVE_READBACK');
  const b=archive.decrypt(bytes,config.key),db=b.groups?.database;
  if(b.manifestHash!==reference.manifestHash||b.files.length||!db||
   !['p22-postgres-v1','p22-postgres-r1'].includes(db.format)||
   b.groups.config?.backupId!==backupId||backupId!=='backup-'+digest(db))fail('IAM_MVP_ARCHIVE_READBACK');
  return db;
 }
 async function verifyArchive(proof){
  if(!proof||!sha(proof.snapshotDigest)||!sha(proof.securityDigest)||!proof.roleArchive||
   proof.roleArchive.scope!==p.scope||proof.roleArchive.epoch!==p.epoch)return false;
  const db=await openReference(proof.reference,proof.backupId);
  return db.format==='p22-postgres-r1'&&digest(db)===proof.snapshotDigest&&
   db.securityDigest===proof.securityDigest&&equal(db.roleArchive,proof.roleArchive);
 }
 // BackupService has already written and read back the encrypted immutable
 // Drive object before calling this port; actual publication is that object
 // plus the existing durable ledger, not a second registry or signer.
 const publishArchive=async proof=>await verifyArchive(proof);
 const r1={mode:'CONTROLLED',scope:p.scope,epoch:p.epoch,ownerSubjects,verifyArchive};
 async function verifyStartup({client,database,scope,epoch,revision,registerDigest,registryHead,currentBackup}){
  if(!['MASTER_NATIVE','PROTECTED'].includes(currentBackup?.mode))fail('IAM_MVP_BACKUP_RECEIPT_REQUIRED');
  const receipt=validateReceipt(currentBackup.receipt);
  if(database!==expectedDatabase||scope!==p.scope||epoch!==p.epoch||
   registryHead?.scope!==scope||registryHead?.epoch!==epoch||registryHead?.digest!==registerDigest||
   !sha(registerDigest)||receipt.validUntil<=Date.now())fail('IAM_MVP_STARTUP_PROOF_REQUIRED');
  // Existing authenticated ledger and exact private pre-update object,
  // both outside SQL; rollback/readback refs from protected executor only.
  const ledger=await config.ledger.readExisting(),record=ledger.records[receipt.backupId];
  if(!record||record.integrity?.status!=='PASS'||!equal(record.reference,receipt.reference))fail('IAM_MVP_BACKUP_LEDGER_REQUIRED');
  if(currentBackup.mode==='MASTER_NATIVE'){
   const matches=Object.values(ledger.commands??{}).filter(c=>c.releaseEvidence?.operationId===currentBackup.operationId);
   if(matches.length!==1)fail('IAM_MVP_BACKUP_LEDGER_REQUIRED');
   const command=matches[0],{readbackRef,ledgerRecord,...proof}=command.releaseEvidence;
   if(proof.version!==1||proof.backupId!==receipt.backupId||proof.observedAt!==receipt.observedAt||
    proof.ledgerRef!==receipt.ledgerRef||readbackRef!==receipt.readbackRef||digest(proof)!==readbackRef||
    digest(ledgerRecord)!==receipt.ledgerRef||!equal(proof.reference,receipt.reference)||
    proof.claim?.floor?.digest!==registerDigest||proof.claim?.binding!=='request:/_iam/r1/p22/admin/release-prepare'||
    !equal(ledgerRecord.reference,record.reference)||!equal(ledgerRecord.blobs,record.blobs)||
    !equal(ledgerRecord.schemas,record.schemas)||!equal(ledgerRecord.command,{fingerprint:command.fingerprint,status:command.status,result:command.result}))
     fail('IAM_MVP_BACKUP_LEDGER_REQUIRED');
  }
  const backup=await openReference(receipt.reference,receipt.backupId);
  if(backup.format==='p22-postgres-r1'&&
   (backup.roleArchive?.scope!==scope||backup.roleArchive?.epoch!==epoch))fail('IAM_MVP_ARCHIVE_SCOPE');
  const local=await captureR1StartupEvidence(client,r1);
  if(local.roleArchive.revision!==revision||!sha(local.securityDigest))fail('IAM_MVP_STARTUP_PROOF_REQUIRED');
  // Actual local readback and external current floor, not independent SQL
  // evidence. QUARANTINED is rejected by caller. No restored READY opening.
  return {verified:true,database,scope,epoch,revision,registerDigest,securityDigest:local.securityDigest};
 }
 return {authorityConfig:{documentId,scope:p.scope,epoch:p.epoch,readAccessToken,
  ...(direct?{targetRef:p.targetRef}:{effect:{endpoint:p.endpoint,targetRef:p.targetRef,principal:p.machineSubject,readCredential}})},
  runtime:{audience:p.audience,buildPolicy:p.buildPolicy,sessionKey,rateKey,ratePolicies:p.ratePolicies,
   ...paths,peerFromRequest:req=>{
    const peer=req?.socket?.remoteAddress;
    // Trust actual transport peer, never unverified forwarded headers. A
    // shared ingress proxy conservatively shares its rate bucket.
    if(!isIP(peer??''))fail('IAM_TRUSTED_PEER_REQUIRED');return peer;
   }},verifyStartup:deferred?null:verifyStartup,publishArchive:deferred?null:publishArchive,verifyArchive:deferred?null:verifyArchive};
}
