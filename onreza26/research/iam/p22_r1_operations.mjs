import {digest} from '../../core/contracts.mjs';
import {fail} from '../../core/security.mjs';
import {packageManifest,identifier} from '../../core/package_manifest.mjs';
import {bindOrdinaryDownload,assertOrdinaryDownload,assertCurrentCompletionOrigin,assertCompletionReadPins} from './durable_download.mjs';
import {saveReceipt} from '../../adapters/admin_facts.mjs';

const deny=()=>fail('IAM_OPERATION_BINDING_REQUIRED',403);
const one=async(c,sql,args)=>(await c.query(sql,args)).rows[0];
const S='p22_stage26.';
const key=(a,op)=>[a.uid,a.iid,op];

// Internal request-bound adapter. Initial binding is called only by the
// existing package/plan creator AFTER its original ACL/graph/storage checks.
export function createR1Operations({claims,clock,guardUpload,resolveChild=null}){
 if(typeof guardUpload!=='function')throw Error('IAM_OPERATION_GUARD_REQUIRED');
 function actor(a){if(a?.uid!==claims.sub||a.iid!==claims.iid||a.sid!==claims.sid||a.roleVersion!==claims.rv||a.product!==claims.product)deny();}
 async function packet(c,a,op){
  const row=await one(c,'SELECT * FROM '+S+'package_admissions WHERE (uid,iid,operation_id)=($1,$2,$3) FOR SHARE',key(a,op));
  if(row&&(row.cancelled||row.manifest?.operationId!==op||row.manifest.direction!==row.direction||
   row.manifest.manifestHash!==row.manifest_hash||packageManifest(row.manifest).fingerprint!==row.fingerprint))deny();
  return row;
 }
 async function plan(c,a,op){
  const row=await one(c,'SELECT * FROM '+S+'v2_plans WHERE (uid,iid,operation_id)=($1,$2,$3) FOR SHARE',key(a,op));
  if(row&&(row.cancelled||row.payload?.operationId!==op||digest(row.payload)!==row.plan_hash||
   row.payload.actor?.[0]!==a.uid||row.payload.actor?.[1]!==a.iid))deny();
  return row;
 }
 async function uploadState(c,a,op){
  actor(a);if(!identifier(op))deny();
  await guardUpload(c,a);
  const x=await one(c,"SELECT l.revision AS trust_revision,u.generation AS user_generation,x.generation AS installation_generation,i.key_version FROM "+S+"iam_trust_links l JOIN "+S+"iam_user_security u USING(uid) JOIN "+S+"installation_security x USING(iid) JOIN "+S+"iam_installation_identity i USING(iid) WHERE l.uid=$1 AND l.iid=$2 AND l.status='ACTIVE' AND NOT u.blocked AND NOT x.blocked FOR SHARE OF l,u,x,i",[a.uid,a.iid]);
  const m=await packet(c,a,op),v=await plan(c,a,op);
  if(!x||!m&&!v||op.startsWith('p22-v2-')!==!!v||m&&m.direction!=='upload'||v&&v.payload.direction!=='upload'||
   v&&(!!v.payload.transfer!==!!m||m&&digest(v.payload.transfer)!==digest(m.manifest)))deny();
  for(const row of [m,v].filter(Boolean))if(String(row.role_version)!==String(a.roleVersion)||String(row.installation_generation)!==String(a.installationGeneration))deny();
  return {version:1,uid:a.uid,iid:a.iid,operationId:op,roleVersion:String(a.roleVersion),
   trustRevision:String(x.trust_revision),userGeneration:String(x.user_generation),installationGeneration:String(x.installation_generation),keyVersion:String(x.key_version),
   manifestHash:m?.manifest_hash??null,planHash:v?.plan_hash??null};
 }
 const uploadKey=(a,op)=>'iam-r1-upload:'+digest(key(a,op));
 async function bindUpload(c,a,op){const b=await uploadState(c,a,op);await saveReceipt(c,uploadKey(a,op),b,b);}
 async function assertUpload(c,a,op){
  const b=await uploadState(c,a,op),k=uploadKey(a,op);
  const r=await one(c,'SELECT fingerprint,payload FROM '+S+'receipts WHERE key=$1',[k]);
  if(!r||r.fingerprint!==digest(b)||r.payload?.receiptId!==k||r.payload.source!=='authoritative-sql')deny();
  const actual=Object.fromEntries(Object.keys(b).map(k=>[k,r.payload[k]]));
  if(digest(actual)!==digest(b))deny();
  return b;
 }
 async function bindDownload(c,a,op){actor(a);return bindOrdinaryDownload(c,claims,op,clock(),async()=>true,resolveChild);}
 async function assertDownload(c,a,op,pins={}){
  actor(a);
  const b=await one(c,'SELECT manifest_hash,plan_hash FROM '+S+'iam_download_bindings WHERE (uid,iid,operation_id)=($1,$2,$3) FOR SHARE',key(a,op));
  if(!b||pins.manifestHash!==undefined&&pins.manifestHash!==b.manifest_hash||pins.planHash!==undefined&&pins.planHash!==b.plan_hash)deny();
  return assertOrdinaryDownload(c,claims,{operationId:op,manifestHash:b.manifest_hash,planHash:b.plan_hash},clock(),resolveChild);
 }
 async function archivedDownload(c,a,op,manifestHash){
  const pin=await assertDownload(c,a,op,{manifestHash});
  const snap=await one(c,"SELECT sha,payload FROM "+S+"snapshots WHERE id=$1 AND scope='client:public'",[pin.snapshotId]);
  if(!snap||snap.sha!==pin.snapshotId.slice(7)||digest(snap.payload)!==snap.sha||snap.payload.scope!=='client:public')deny();
  return {head:{scope:snap.payload.scope,catalogRevision:snap.payload.catalogRevision,snapshotId:pin.snapshotId,snapshotHash:snap.sha},snapshot:snap.payload};
 }
 async function completionOrigin(c,a,origin,pins){
  actor(a);return assertCurrentCompletionOrigin(c,claims,origin,pins,clock());
 }
 async function completionRead(c,a,pins){
  actor(a);return assertCompletionReadPins(c,claims,pins,clock());
 }
 return Object.freeze({guardUpload,bindUpload,assertUpload,bindDownload,assertDownload,archivedDownload,
  completionOrigin,completionRead});
}
