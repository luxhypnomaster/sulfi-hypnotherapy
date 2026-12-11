import {createHash,randomUUID} from 'node:crypto';
import {mkdir,open,readFile,rename,rmdir,unlink,lstat} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';
import archive from '../../experimental/backup22.cjs';
import {driveChunkBytes} from './drive_binary.mjs';
import {fail} from '../core/security.mjs';

export const backupHash=bytes=>createHash('sha256').update(bytes).digest('hex');
export const emptyGroups=()=>Object.fromEntries(archive.groups.map(name=>[name,null]));

export class DriveBackupStorage {
 constructor(drive) {
  this.drive=drive;
  this.privateVerified=true;
 }
 async capacity() {
  return this.drive.backupFreeBytes();
 }
 async reserve() {
  return this.drive.allocateId();
 }
 async put(bytes,{sha256,bytes:length,objectId}) {
  const descriptor={sha256,byteLength:length,mime:'application/octet-stream'};
  const id=objectId??await this.reserve();
  if(objectId) {
   try {
    await this.drive.verifyDirectUpload({fileId:id},descriptor);
    return {id,sha256,bytes:length};
   } catch(error) {
    if(error.code!=='DRIVE_FILE_NOT_FOUND') throw error;
   }
  }
  const upload=await this.drive.begin(descriptor,id);
  for(let offset=0;offset<length;) {
   let result;
   try {
    result=await this.drive.upload(upload,descriptor,offset,bytes.subarray(offset,offset+driveChunkBytes));
   } catch(error) {
    if(!['DRIVE_NETWORK','DRIVE_RETRY_REQUIRED'].includes(error.code)) throw error;
    result=await this.drive.upload(upload,descriptor);
   }
   if(result.offset<=offset || result.offset>length ||
      (result.offset===length)!==result.committed) fail('BACKUP_UPLOAD_INCOMPLETE');
   offset=result.offset;
  }
  await this.drive.verifyDirectUpload(upload,descriptor);
  return {id,sha256,bytes:length};
 }
 async read({id,sha256,bytes:length}) {
  if(!Number.isSafeInteger(length)||length<1||length>64*1024*1024) fail('BACKUP_OBJECT_LIMIT',422);
  const descriptor={sha256,byteLength:length,mime:'application/octet-stream'};
  const chunks=[];
  for(let offset=0;offset<length;offset+=driveChunkBytes) {
   chunks.push(await this.drive.readRange(id,descriptor,offset,Math.min(driveChunkBytes,length-offset)));
  }
  return Buffer.concat(chunks,length);
 }
}

export class BackupLedger {
 constructor(root,key) {
  if(!isAbsolute(root??'') || !Buffer.isBuffer(key) || key.length!==32) fail('BACKUP_LEDGER_CONFIG');
  Object.assign(this,{root,key});
 }
 // Read existing authenticated ledger without a lock, mkdir, initialization,
 // or write. Atomic rename by the existing writer makes the snapshot whole.
 // Under GAS7 startup the external parent prevents ordinary backup writes.
 async readExisting() {
  const info=await lstat(this.root);
  if(!info.isDirectory()||(info.mode&0o077)!==0||info.uid!==process.getuid())fail('BACKUP_LEDGER_PRIVATE_REQUIRED');
  const path=join(this.root,'ledger.enc'),f=await lstat(path);
  if(!f.isFile()||(f.mode&0o077)!==0||f.uid!==process.getuid()||f.size>64*1024*1024)fail('BACKUP_LEDGER_PRIVATE_REQUIRED');
  const data=await readFile(path),state=archive.decrypt(data,this.key).groups.config;
  if(state?.version!==1||!state.records||typeof state.records!=='object')fail('BACKUP_LEDGER_FORMAT');
  return state;
 }
 async run(action) {
  // The operator provisions this private persistent mount independently of SQL.
  const info=await lstat(this.root);
  if(!info.isDirectory() || (info.mode&0o077)!==0 || info.uid!==process.getuid()) fail('BACKUP_LEDGER_PRIVATE_REQUIRED');
  const lock=join(this.root,'.backup-lock');
  try { await mkdir(lock,{mode:0o700}); }
  catch(error) {
   if(error.code==='EEXIST') fail('BACKUP_BUSY',409);
   throw error;
  }
  const path=join(this.root,'ledger.enc');
  try {
   let data;
   try { data=await readFile(path); }
   catch(error) { if(error.code!=='ENOENT') throw error; }
   const state=data ? archive.decrypt(data,this.key).groups.config : {
    version:1,records:{},blobs:{},events:[],commands:{},pins:{},dirty:{},historyKnown:false,
   };
   if(state?.version!==1) fail('BACKUP_LEDGER_FORMAT');
   const atomic=async(target,bytes)=>{
    const tmp=join(this.root,'pending-'+randomUUID());
    const fd=await open(tmp,'wx',0o600);
    try { await fd.writeFile(bytes); await fd.sync(); }
    finally { await fd.close(); }
    await rename(tmp,target);
    const dir=await open(this.root,'r');
    try { await dir.sync(); } finally { await dir.close(); }
   };
   const save=()=>atomic(path,archive.encrypt(archive.pack({...emptyGroups(),config:state},[]),this.key));
   const staged=slot=>{
    if(!/^[a-f0-9]{64}$/.test(slot)) fail('BACKUP_UPLOAD_SLOT_INVALID');
    return join(this.root,'upload-'+slot+'.enc');
   };
   const staging={
    read:slot=>readFile(staged(slot)),
    write:(slot,bytes)=>atomic(staged(slot),bytes),
    discard:async slot=>{await unlink(staged(slot)).catch(error=>{if(error.code!=='ENOENT') throw error;});},
   };
   return await action(state,save,staging);
  } finally {
   await rmdir(lock);
  }
 }
}
