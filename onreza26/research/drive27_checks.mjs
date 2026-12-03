import {createHash} from 'node:crypto';
import {driveChunkBytes} from '../adapters/drive_binary.mjs';

const fail = code => { throw Object.assign(new Error(code),{code}); };
const isId = value => typeof value==='string' && /^[A-Za-z0-9_-]{1,180}$/.test(value);
const safeCode = error => /^[A-Z][A-Z0-9_]{2,64}$/.test(error?.code ?? '') ? error.code : 'PROBE_UNAVAILABLE';

// Read every byte from the private provider object, not just its advertised hash.
export async function verifyPrivateBytes(adapter,fileId,descriptor) {
 const digest=createHash('sha256');
 let total=0;
 while(total<descriptor.byteLength) {
  const length=Math.min(driveChunkBytes,descriptor.byteLength-total);
  const bytes=await adapter.readRange(fileId,descriptor,total,length);
  if (!Buffer.isBuffer(bytes) || bytes.length!==length) fail('PRIVATE_BYTE_LENGTH_MISMATCH');
  digest.update(bytes);
  total+=bytes.length;
 }
 const sha256=digest.digest('hex');
 if (sha256!==descriptor.sha256) fail('PRIVATE_BYTE_SHA_MISMATCH');
 return {bytes:total,sha256};
}

// Probe-only cleanup. Caller passes the newly allocated ID, not an existing file.
// Refuse to delete if identity, parent, MIME or owner cannot be established.
export async function cleanupSyntheticFile({auth,fileId,folderId,ownerPermissionId,descriptor}) {
 if (![fileId,folderId,ownerPermissionId].every(isId) || fileId===folderId) fail('SYNTHETIC_CLEANUP_SCOPE');
 const path=encodeURIComponent(fileId);
 const fields='?fields=id,name,parents,trashed,mimeType,permissions(id,type,role,allowFileDiscovery)';
 const before=await auth(path+fields);
 if (before.status===404) return {state:'absent'};
 if (before.status!==200) fail('SYNTHETIC_CLEANUP_READ_FAILED');
 const row=await before.json();
 const permissions=Array.isArray(row?.permissions)?row.permissions:[];
 const owner=permissions.filter(p=>p?.id===ownerPermissionId && p.type==='user' && p.role==='owner');
 const others=permissions.filter(p=>!owner.includes(p));
 // Also permit cleanup of the same test object after optional link revocation failed.
 if (row?.id!==fileId || row.name!=='asset-'+fileId || row.trashed!==false ||
     row.mimeType!==descriptor.mime || row.parents?.length!==1 || row.parents[0]!==folderId ||
     owner.length!==1 || others.length>1 ||
     others.some(p=>p?.type!=='anyone' || p.role!=='reader' || p.allowFileDiscovery!==false)) {
  fail('SYNTHETIC_CLEANUP_SCOPE');
 }
 // A lost DELETE response is reconciled by an independent GET.
 try { await auth(path,{method:'DELETE'}); } catch { /* read back below */ }
 const after=await auth(path+fields);
 if (after.status!==404) fail('SYNTHETIC_CLEANUP_UNCONFIRMED');
 return {state:'deleted'};
}

export async function withSyntheticCleanup(options,run) {
 let original;
 try { return await run(); }
 catch(error) { original=error; throw error; }
 finally {
  try {
   const result=await cleanupSyntheticFile(options);
   options.record('synthetic-cleanup',{checked:true,...result});
  } catch(error) {
   if(original) options.record('probe-failure-before-cleanup',{code:safeCode(original)});
   options.record('synthetic-cleanup-error',{syntheticFileId:options.fileId,code:safeCode(error)});
   throw error;
  }
 }
}
