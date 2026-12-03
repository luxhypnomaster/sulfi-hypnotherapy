import {digest} from '../core/contracts.mjs';
import {capsuleSha,declaredCapsuleRoots} from '../core/capsule_models.mjs';
import {capsuleValidatorVersion,inspectCapsuleStream} from '../core/capsule_zip.mjs';
import {exactFields,identifier,packageManifest,packageMediaReceiptKey,packageScope,transferDescriptor} from '../core/package_manifest.mjs';
import {checkSession,fail} from '../core/security.mjs';

const requestFields=new Set(['scope','operationId','item']);
const proofIdentityFields=['scope','catalogItemId','zipSha256','byteLength','validatorVersion'];
const proofKey=pin=>'capsule-proof:'+digest(pin);
const versionValue=value=>typeof value==='string' && /^[1-9][0-9]{0,19}$/.test(value);
const readReceipt=async(db,key)=>(await db.query(
 'SELECT fingerprint,payload FROM p22_stage26.receipts WHERE key=$1',[key])).rows[0];

export function capsulePin(scope,item) {
 if (scope!==packageScope) fail('SCOPE_DENIED',403);
 if (!item || !identifier(item.contentId) || !capsuleSha(item.sha256) ||
     item.revisionId!==item.sha256 || item.mime!=='application/zip' || !transferDescriptor(item) ||
     !Array.isArray(item.dependencies) || item.dependencies.length!==0) fail('CAPSULE_DESCRIPTOR_INVALID',422);
 return {scope,catalogItemId:item.contentId,zipSha256:item.sha256,byteLength:item.byteLength,
  validatorVersion:capsuleValidatorVersion};
}

export const capsuleDescriptor=pin=>({sha256:pin.zipSha256,byteLength:pin.byteLength,mime:'application/zip'});

export async function binding(db,identity,operationId,pin) {
 const row=(await db.query(`SELECT a.manifest, a.manifest_hash, a.fingerprint, a.role_version, a.installation_generation,
   media.drive_file_id AS uploaded_id, published.drive_file_id AS recorded_id
  FROM p22_stage26.package_admissions a
  JOIN p22_stage26.package_media media USING (uid,iid,operation_id)
  JOIN p22_stage26.published_media published ON published.sha256=media.sha256
  WHERE a.uid=$1 AND a.iid=$2 AND a.operation_id=$3 AND a.direction='upload' AND NOT a.cancelled
    AND media.verified AND published.content_id=$4 AND published.revision_id=$5 AND media.sha256=$5
    AND published.byte_length=$6 AND published.mime='application/zip'`,
 [identity.uid,identity.iid,operationId,pin.catalogItemId,pin.zipSha256,pin.byteLength])).rows[0];
 if (!row || row.uploaded_id!==row.recorded_id) fail('CAPSULE_UPLOAD_PROOF_REQUIRED',409);
 const {manifest}=row.manifest;
 const ref=manifest?.files?.find(file=>file.contentId===pin.catalogItemId && file.revisionId===pin.zipSha256);
 if (!ref || ref.sha256!==pin.zipSha256 || ref.byteLength!==pin.byteLength || ref.mime!=='application/zip' ||
     row.manifest.operationId!==operationId || row.manifest.direction!=='upload' ||
     row.manifest.manifestHash!==row.manifest_hash || packageManifest(row.manifest).fingerprint!==row.fingerprint) {
  fail('CAPSULE_UPLOAD_PROOF_REQUIRED',409);
 }
 const receiptId=packageMediaReceiptKey(identity,operationId),receipt=await readReceipt(db,receiptId);
 const r=receipt?.payload;
 if (receipt?.fingerprint!==row.manifest_hash || r?.receiptId!==receiptId || r?.direction!=='upload' ||
     r?.verified!==true || r?.manifestHash!==row.manifest_hash || r?.operationId!==operationId ||
     r?.files!==manifest.files.length) fail('CAPSULE_UPLOAD_PROOF_REQUIRED',409);
 return {uid:identity.uid,iid:identity.iid,operationId,roleVersion:Number(row.role_version),
  installationGeneration:Number(row.installation_generation),driveFileId:row.recorded_id,
  uploadReceiptId:receiptId,uploadReceiptHash:digest(r)};
}

function checkProof(row,pin,roots,expectedBinding) {
 if (!row) fail('CAPSULE_PROOF_REQUIRED',409);
 const {proof,storage}=row.payload;
 if (!proof || !storage || row.fingerprint!==digest(row.payload) || proof.proofId!==proofKey(pin) ||
     proofIdentityFields.some(key=>proof[key]!==pin[key]) || proof.transferReceiptId!==storage.uploadReceiptId ||
     !capsuleSha(proof.manifestId) || !capsuleSha(proof.closureHash) || !versionValue(storage.version)) {
  fail('CAPSULE_PROOF_INTEGRITY');
 }
 if (digest(proof.roots)!==digest(roots)) fail('CAPSULE_ROOTS_MISMATCH',409);
 if (expectedBinding && digest({...expectedBinding,version:storage.version})!==digest(storage)) {
  fail('CAPSULE_STORAGE_BINDING_CHANGED',409);
 }
 return row.payload;
}

export class CapsuleProofs {
 #reading=false;
 constructor(repository,store) {
  this.repository=repository;
  this.store=store;
 }

 async #authority(db,claims) {
  const actor=await this.repository.session(claims.sid,db);
  checkSession(actor,claims,this.repository.clock());
  if (!['OWNER','ADMIN'].includes(actor.role)) fail('PUBLISH_DENIED',403);
  return actor;
 }

 async #current(db,claims,operationId,pin) {
  const actor=await this.#authority(db,claims);
  const source=await binding(db,actor,operationId,pin);
  if (source.roleVersion!==actor.roleVersion || source.installationGeneration!==actor.installationGeneration) {
   fail('PACKAGE_REVOKED',403);
  }
  return source;
 }

 async prepare(claims,request) {
  if (!exactFields(request,requestFields) || !identifier(request.operationId)) fail('CAPSULE_PROOF_REQUEST_INVALID',422);
  const {scope,operationId,item}=request,pin=capsulePin(scope,item);
  const roots=declaredCapsuleRoots(item.capsuleRoots),key=proofKey(pin);
  const {source,prior}=await this.repository.transaction(async db=>{
   const source=await this.#current(db,claims,operationId,pin);
   return {source,prior:await readReceipt(db,key)};
  },{applyFailureInjection:false});
  const store=await this.store();
  if (prior) {
   const {proof,storage}=checkProof(prior,pin,roots,source);
   await this.#readback(store,pin,storage);
   await this.repository.transaction(async db=>{
    const current=await this.#current(db,claims,operationId,pin);
    if (digest(current)!==digest(source)) fail('CAPSULE_STORAGE_BINDING_CHANGED',409);
   },{applyFailureInjection:false});
   return proof;
  }
  if (this.#reading) fail('CAPSULE_PROOF_BUSY',409);
  this.#reading=true;
  try {
   const signal=AbortSignal.timeout(120000);
   const {stream,version}=await store.openCapsuleObject(source.driveFileId,capsuleDescriptor(pin),{signal});
   if (!versionValue(version)) fail('CAPSULE_STORAGE_VERSION_INVALID');
   const result=await inspectCapsuleStream(stream,capsuleDescriptor(pin),{signal});
   if (digest(result.roots)!==digest(roots)) fail('CAPSULE_ROOTS_MISMATCH',409);
   const storage={...source,version};
   await this.#readback(store,pin,storage);
   signal.throwIfAborted();
   return await this.repository.transaction(async db=>{
    const current=await this.#current(db,claims,operationId,pin);
    if (digest(current)!==digest(source)) fail('CAPSULE_STORAGE_BINDING_CHANGED',409);
    const duplicate=await readReceipt(db,key);
    if (duplicate) {
     const prepared=checkProof(duplicate,pin,roots,current);
     if (prepared.storage.version!==version) fail('CAPSULE_STORAGE_BINDING_CHANGED',409);
     return prepared.proof;
    }
    const proof={source:'authoritative-sql',proofId:key,...pin,...result,
     transferReceiptId:source.uploadReceiptId,verifiedAt:new Date(this.repository.clock()*1000).toISOString()};
    const payload={proof,storage};
    await db.query('INSERT INTO p22_stage26.receipts VALUES ($1,$2,$3)',[key,digest(payload),payload]);
    return checkProof(await readReceipt(db,key),pin,roots,current).proof;
   });
  } catch (error) {
   if (error.code==='40001' || error.code==='23505') fail('CAPSULE_PROOF_BUSY',409);
   throw error;
  } finally { this.#reading=false; }
 }

 async #readback(store,pin,{driveFileId,version}) {
  if (await store.capsuleObjectVersion(driveFileId,capsuleDescriptor(pin))!==version) {
   fail('CAPSULE_STORAGE_BINDING_CHANGED',409);
  }
 }

 // Invoked only by an explicitly enabled caller, inside the publication transaction.
 async assertSnapshot(db,snapshot) {
  const items=snapshot.items.filter(item=>item.mime==='application/zip');
  if (items.length>64) fail('CAPSULE_PROOF_LIMIT',422);
  if (!items.length) return;
  const store=await this.store();
  for (const item of items) {
   if (!item.capsuleRoots) fail('CAPSULE_PROOF_REQUIRED',409);
   const pin=capsulePin(snapshot.scope,item),roots=declaredCapsuleRoots(item.capsuleRoots);
   const row=await readReceipt(db,proofKey(pin));
   const {storage}=checkProof(row,pin,roots);
   const current=await binding(db,storage,storage.operationId,pin);
   checkProof(row,pin,roots,current);
   await this.#readback(store,pin,storage);
  }
 }
}
