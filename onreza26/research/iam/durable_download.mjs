import {digest} from '../../core/contracts.mjs';
import {identifier,packageManifest,revisionId} from '../../core/package_manifest.mjs';
import {assertBoundSession} from './bound_session.mjs';
const S='p22_stage26.';
const deny=(code='IAM_DOWNLOAD_DENIED')=>{const e=new Error(code);e.code=code;e.status=403;throw e;};
const sha=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const equal=(a,b)=>a!=null&&b!=null&&String(a)===String(b);
const one=async(c,sql,args)=>(await c.query(sql,args)).rows[0];
async function rows(c,claims,op) {
 const key=[claims.sub,claims.iid,op];
 const packet=await one(c,'SELECT * FROM '+S+'package_admissions WHERE (uid,iid,operation_id)=($1,$2,$3) FOR SHARE',key);
 const plan=await one(c,'SELECT * FROM '+S+'v2_plans WHERE (uid,iid,operation_id)=($1,$2,$3) FOR SHARE',key);
 if(!packet&&!plan || op.startsWith('p22-v2-')!==!!plan)deny();
 let snapshotId,rootHash,files=[];
 if(packet){
  if(packet.cancelled||packet.direction!=='download'||packet.manifest?.direction!=='download'||
     packet.manifest.operationId!==op||packet.manifest.manifestHash!==packet.manifest_hash)deny();
  const validated=packageManifest(packet.manifest);
  if(validated.fingerprint!==packet.fingerprint)deny('IAM_DOWNLOAD_PIN_MISMATCH');
  snapshotId=packet.manifest.snapshotId;rootHash=packet.manifest.manifest.root.sha256;
  files=packet.manifest.manifest.files.map(f=>f.sha256);
 }
 if(plan){
  const p=plan.payload;
  if(plan.cancelled||p?.direction!=='download'||p.scope!=='client:public'||p.operationId!==op||
     digest(p)!==plan.plan_hash||!Array.isArray(p.actor)||p.actor[0]!==claims.sub||p.actor[1]!==claims.iid||
     !sha(p.pin?.sha256)||!Array.isArray(p.meta?.files)||p.meta.files.some(f=>!sha(f.sha256)))deny('IAM_DOWNLOAD_PIN_MISMATCH');
  if(!!p.transfer!==!!packet||packet&&(digest(p.transfer)!==digest(packet.manifest)||
     snapshotId!==p.snapshotId||rootHash!==p.pin.sha256))deny('IAM_DOWNLOAD_PIN_MISMATCH');
  snapshotId=p.snapshotId;rootHash=p.pin.sha256;files=[...files,...p.meta.files.map(f=>f.sha256)];
 }
 if(!revisionId(snapshotId)||!sha(rootHash))deny('IAM_DOWNLOAD_PIN_MISMATCH');
 return {packet,plan,snapshotId,rootHash,files:[...new Set(files)]};
}
async function security(c,claims){
 const row=await one(c,`SELECT l.revision AS trust_revision,u.generation AS user_generation,
 x.generation AS installation_generation,i.key_version
 FROM p22_stage26.iam_trust_links l
 JOIN p22_stage26.iam_user_security u USING(uid)
 JOIN p22_stage26.installation_security x USING(iid)
 JOIN p22_stage26.iam_installation_identity i USING(iid)
 WHERE l.uid=$1 AND l.iid=$2 AND l.status='ACTIVE' AND NOT u.blocked AND NOT x.blocked
 FOR SHARE OF l,u,x,i`,[claims.sub,claims.iid]);
 if(!row)deny();
 return row;
}
async function notDenied(c,pins){
 const row=await one(c,`SELECT 1 FROM p22_stage26.iam_content_denials
 WHERE (pin_kind='SNAPSHOT' AND pin_hash=$1) OR (pin_kind='ROOT' AND pin_hash=$2)
 OR (pin_kind='BLOB' AND pin_hash=ANY($3::text[])) LIMIT 1`,
 [pins.snapshotId.slice(7),pins.rootHash,pins.files]);
 if(row)deny('IAM_CONTENT_SECURITY_DENIED');
}
// Call ONLY in the same SQL transaction as the first successful creation of
// the exact package/plan and its full entitlement/closure/storage checks.
// authorizeInitial is a mandatory server-owned authorization callback, not a
// client assertion. Never invoke this to silently upgrade a legacy admission.
export async function bindOrdinaryDownload(c,claims,operationId,now,authorizeInitial,resolveChild=null){
 if(!identifier(operationId)||typeof authorizeInitial!=='function')deny();
 await assertBoundSession(c,claims,now);
 const p=await rows(c,claims,operationId);
 const old=await one(c,'SELECT 1 FROM '+S+'iam_download_bindings WHERE (uid,iid,operation_id)=($1,$2,$3)',[claims.sub,claims.iid,operationId]);
 if(old)deny('IAM_DOWNLOAD_ALREADY_BOUND');
 const x=await security(c,claims);
 if(p.packet&&(Number(p.packet.expires_at)<=now||!equal(p.packet.role_version,claims.rv)||!equal(p.packet.installation_generation,x.installation_generation))||
    p.plan&&(Number(p.plan.payload.expiresAt)<=now||!equal(p.plan.role_version,claims.rv)||!equal(p.plan.installation_generation,x.installation_generation)))deny();
 const head=await one(c,"SELECT payload FROM "+S+"heads WHERE scope='client:public' FOR SHARE",[]);
 const snapshot=await one(c,"SELECT sha,payload FROM "+S+"snapshots WHERE id=$1 AND scope='client:public'",[p.snapshotId]);
 if(head?.payload?.snapshotId!==p.snapshotId||!snapshot||snapshot.sha!==p.snapshotId.slice(7)||
    digest(snapshot.payload)!==snapshot.sha||head.payload.snapshotHash!==snapshot.sha)deny();
 if(await authorizeInitial(c,{claims,operationId,snapshotId:p.snapshotId})!==true)deny();
 await notDenied(c,p);
 await notDeniedChild(c,claims,p,resolveChild);
 await c.query(`INSERT INTO p22_stage26.iam_download_bindings
 (uid,iid,operation_id,package_operation_id,plan_operation_id,snapshot_id,manifest_hash,plan_hash,trust_revision,
 user_generation,installation_generation,key_version,admitted_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
 [claims.sub,claims.iid,operationId,p.packet?operationId:null,p.plan?operationId:null,p.snapshotId,
 p.packet?.manifest_hash??null,p.plan?.plan_hash??null,x.trust_revision,x.user_generation,x.installation_generation,x.key_version,now]);
}
// Existing signed short session must be valid; technical renewal is transparent.
// No prior entitlement/HEAD/role/operation TTL recheck for this immutable
// ordinary download. Current security fences and exact file/range are mandatory.
// Use inside the byte-delivery transaction; actual transport and storage
// locator/hash verification remain required. Not a portable URL or bearer.
export async function assertOrdinaryDownload(c,claims,{operationId,manifestHash=null,planHash=null,file=null},now,resolveChild=null){
 if(!identifier(operationId))deny();
 await assertBoundSession(c,claims,now);
 const b=await one(c,'SELECT * FROM '+S+'iam_download_bindings WHERE (uid,iid,operation_id)=($1,$2,$3) FOR SHARE',[claims.sub,claims.iid,operationId]);
 if(!b||manifestHash!==b.manifest_hash||planHash!==b.plan_hash)deny('IAM_DOWNLOAD_PIN_MISMATCH');
 const p=await rows(c,claims,operationId);
 if(b.snapshot_id!==p.snapshotId||b.manifest_hash!==(p.packet?.manifest_hash??null)||b.plan_hash!==(p.plan?.plan_hash??null))deny('IAM_DOWNLOAD_PIN_MISMATCH');
 const x=await security(c,claims);
 if(!['trust_revision','user_generation','installation_generation','key_version'].every(k=>equal(b[k],x[k])))deny();
 await notDenied(c,p);
 await notDeniedChild(c,claims,p,resolveChild);
 if(file!==null){
  const {contentId,revisionId:revision,sha256,byteLength,offset,length}=file;
  const descriptor=p.packet?.manifest.manifest.files.find(f=>f.contentId===contentId&&f.revisionId===revision&&f.sha256===sha256&&f.byteLength===byteLength);
  if(!descriptor||!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(length)||length<=0||
     offset>descriptor.byteLength||length>descriptor.byteLength-offset)deny('IAM_DOWNLOAD_RANGE_DENIED');
  return {operationId,descriptor,offset,length};
 }
 // No bytes authorized by this result. Used for read-only plan metadata / finish
 // checks; caller must also enforce local atomic install and receipt integrity.
 return {operationId,snapshotId:p.snapshotId,manifestHash:b.manifest_hash,planHash:b.plan_hash};
}

// Request-bound completion port. The origin row and historical pins are
// resolved by the product adapter, not supplied as client authority.
export async function assertCurrentCompletionOrigin(c,claims,origin,pins,now){
 if(origin?.product!=='CLIENT'||claims.product!=='CLIENT'||origin.uid!==claims.sub||origin.iid!==claims.iid||
    pins.snapshotId!==origin.baseSnapshotId||pins.rootHash!==origin.programPin?.sha256||
    !revisionId(pins.snapshotId)||!sha(pins.rootHash)||!Array.isArray(pins.files)||
    pins.files.some(f=>!sha(f)))deny('COMPLETION_PROOF_REQUIRED');
 const fence=await one(c,"SELECT recovery_status FROM "+S+"iam_security_state WHERE scope='global' FOR SHARE",[]);
 if(fence?.recovery_status!=='READY')deny('IAM_RECOVERY_CLOSED');
 const session=await assertBoundSession(c,claims,now);
 if(session.product!=='CLIENT')deny();
 const x=await security(c,claims);
 const fields={trustRevision:'trust_revision',userGeneration:'user_generation',
  installationGeneration:'installation_generation',keyVersion:'key_version'};
 for(const [k,col] of Object.entries(fields)){
  if(!Number.isSafeInteger(origin[k])||origin[k]<1||!equal(origin[k],x[col]))
   deny('COMPLETION_ORIGIN_REVOKED');
 }
 // Restore increments installation_generation in the existing quarantine;
 // no refresh, bindDownload or re-admission of this stored origin.
 await notDenied(c,pins);
}
// Current account read is separate from the originating install.
export async function assertCompletionReadPins(c,claims,pinSets,now){
 if(claims.product!=='CLIENT'||!Array.isArray(pinSets)||!pinSets.length||pinSets.length>200)deny();
 const fence=await one(c,"SELECT recovery_status FROM "+S+"iam_security_state WHERE scope='global' FOR SHARE",[]);
 if(fence?.recovery_status!=='READY')deny('IAM_RECOVERY_CLOSED');
 const s=await assertBoundSession(c,claims,now);
 if(s.product!=='CLIENT')deny();
 await security(c,claims);
 for(const p of pinSets){
  if(!revisionId(p.snapshotId)||!sha(p.rootHash)||!Array.isArray(p.files)||
     p.files.some(f=>!sha(f)))deny('COMPLETION_PROOF_REQUIRED');
  await notDenied(c,p);
 }
}

async function notDeniedChild(c,claims,p,resolveChild){
 if(!p.plan?.payload?.child)return;
 if(claims.product!=='CLIENT'||typeof resolveChild!=='function')deny('V2_CHILD_AUTHORITY_REQUIRED');
 const fence=await one(c,"SELECT recovery_status FROM "+S+"iam_security_state WHERE scope='global' FOR SHARE",[]);
 if(fence?.recovery_status!=='READY')deny('IAM_RECOVERY_CLOSED');
 const payload=p.plan.payload;
 const binding=await resolveChild(c,payload);
 if(!binding||digest(binding)!==digest(payload.denyBinding)||
    !Array.isArray(binding.snapshotHashes)||!binding.snapshotHashes.includes(p.snapshotId.slice(7))||
    !Array.isArray(binding.rootPins)||!binding.rootPins.some(r=>r.sha256===p.rootHash)||
    !Array.isArray(binding.blobHashes)||
    [...binding.snapshotHashes,...binding.rootPins.map(r=>r.sha256),...binding.blobHashes].some(h=>!sha(h)))
  deny('V2_CHILD_MAPPING_REQUIRED');
 const row=await one(c,"SELECT 1 FROM "+S+"iam_content_denials WHERE (pin_kind='SNAPSHOT' AND pin_hash=ANY($1::text[])) OR (pin_kind='ROOT' AND pin_hash=ANY($2::text[])) OR (pin_kind='BLOB' AND pin_hash=ANY($3::text[])) LIMIT 1",
  [binding.snapshotHashes,binding.rootPins.map(r=>r.sha256),binding.blobHashes]);
 if(row)deny('IAM_CONTENT_SECURITY_DENIED');
}
