import {lstat,readFile,realpath} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {backupConfig} from './adapters/backup_runtime.mjs';
import {BackupService} from './adapters/backup_service.mjs';
import {fail} from './core/security.mjs';

const safeId=value=>typeof value==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value) &&
 !Object.hasOwn(Object.prototype,value);
async function privateDir(path) {
 if(!isAbsolute(path??'') || await realpath(path)!==path) fail('BACKUP_OPERATOR_DIRECTORY');
 const info=await lstat(path);
 if(!info.isDirectory() || (info.mode&0o077)!==0 || info.uid!==process.getuid()) fail('BACKUP_OPERATOR_DIRECTORY');
 return path;
}

async function main() {
 const [action,backupId,...args]=process.argv.slice(2);
 if(!['inventory','prepare','record'].includes(action) || !safeId(backupId)) fail('BACKUP_OPERATOR_USAGE');
 const {key,ledger}=backupConfig(process.env);
 if(action==='inventory') {
  if(args.length) fail('BACKUP_OPERATOR_USAGE');
  return ledger.run(state=>{
   if(!Object.hasOwn(state.records,backupId)) fail('BACKUP_NOT_FOUND',404);
   const record=state.records[backupId];
   const clean=({id,sha256,bytes})=>({id,sha256,bytes});
   return {backupId,manifest:clean(record.reference),
    encryptedMedia:record.blobs.flatMap(sha=>state.blobs[sha].parts.map(clean))};
  });
 }
 // Only this operator command can preserve an isolated recovery directory.
 // It needs the separately retained ledger plus already downloaded ciphertext.
 const root=await privateDir(process.env.P22_BACKUP_OPERATOR_DIR);
 const service=new BackupService({key,ledger,storage:{privateVerified:true,read:async ref=>{
  if(!safeId(ref.id)) fail('BACKUP_OPERATOR_OBJECT');
  const file=join(root,ref.id);
  const info=await lstat(file);
  if(!info.isFile() || info.uid!==process.getuid() || (info.mode&0o077)!==0 ||
     info.size!==ref.bytes || info.size>64*1024*1024) fail('BACKUP_OPERATOR_OBJECT');
  return readFile(file);
 }}});
 if(action==='prepare') {
  if(args.length!==1||!safeId(args[0])) fail('BACKUP_OPERATOR_USAGE');
  return service.prepareRecovery(backupId,join(root,'restore-'+args[0]));
 }
 if(args.length!==5) fail('BACKUP_OPERATOR_USAGE');
 const [requestId,outcome,externalReceipt,targetRef,preparationId]=args;
 return service.recordRecovery({requestId,backupId,outcome,externalReceipt,targetRef,preparationId});
}

try { console.log(JSON.stringify(await main())); }
catch(error) {
 const code=/^[A-Z][A-Z_]{2,64}$/.test(error?.code??'') ? error.code : 'BACKUP_OPERATOR_FAILED';
 console.error(JSON.stringify({status:'FAIL',code}));
 process.exitCode=1;
}
