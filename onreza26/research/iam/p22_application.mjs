import {PostgresRepository} from '../../adapters/postgres.mjs';
import {PackageAdmission} from '../../adapters/package_admission.mjs';
import {PackageMedia,packageMediaRoutes} from '../../adapters/package_media.mjs';
import {ContentV2} from '../../adapters/content_v2.mjs';
import {CourseApi} from '../../adapters/course.mjs';
import {CapsuleJobs} from '../../adapters/capsule_jobs.mjs';
import {AdminV1,adminV1Routes} from '../../adapters/admin_v1.mjs';
import {StagingAdmin} from '../../adapters/staging_admin.mjs';
import {editMetadataBatch,editProjectionMetadataBatch} from '../../adapters/catalog_metadata_batch.mjs';
import {driveChunkBytes} from '../../adapters/drive_binary.mjs';
import {capability,fields} from '../../core/capsule_meta_v2.mjs';
import {digest} from '../../core/contracts.mjs';
import {fail} from '../../core/security.mjs';
import {lockSecurityRevision} from './security_revision.mjs';
import {createR1Operations} from './p22_r1_operations.mjs';

const prefix='/_iam/r1/p22/',stepPath=prefix+'stepup';
const routes=new Map();
const add=(path,kind,action,access='ordinary',proof=false,max=32768,clientOnly=false)=>
 routes.set(prefix+path,Object.freeze({kind,action,access,proof,max,clientOnly}));
add('catalog/publish-committed','publish',null,'admin',true,2*1024*1024);
for(const batch of [false,true])for(const apply of [false,true]){
 const action=(batch?'metadata-batch':'metadata')+(apply?'-apply':'-preview');
 add('catalog/'+action,batch?'metadataBatch':'metadata',apply,'admin',apply,batch?256*1024:32768);
}
for(const a of ['get','publish','publish-v2','admit','install'])add('course/'+a,'course',a,a.startsWith('publish')?'admin':'ordinary',a.startsWith('publish'),a.startsWith('publish')?160*1024:32768);
for(const a of ['capabilities','upload-plan','download-plan','course-admit','prepare','publish','install']){
 const write=['upload-plan','prepare','publish'].includes(a);
 add('content/v2/'+a,'content',a,write?'admin':'ordinary',write,a==='upload-plan'?2*1024*1024:32768);
}
add('content/v2/child-admit','content','child-admit','ordinary',false,32768,true);
add('content/v2/cascade-preview','content','cascade-preview','admin',false,32768);
for(const a of ['admit','ingest','read'])add('completion/v1/'+a,'completion',a,'ordinary',false,32768,true);
for(const a of ['submit','status','run'])add('capsules/v2/'+a,'capsule',a,'admin');
for(const a of ['admit','status','cancel','file'])add('transfer/'+a,'transfer',a,'mixed',a==='admit'?'upload':false);
for(const a of packageMediaRoutes){
 const upload=['open-upload','upload-offset','upload-chunk','commit-upload'].includes(a);
 add('transfer/'+a,'media',a,upload?'admin':a==='finish-package'?'mixed':'ordinary',a==='finish-package'?'upload':false,a==='upload-chunk'?4*Math.ceil(driveChunkBytes/3)+2048:32768);
}
const publicAdmin=new Set(['ingestContact','ingestRating','rating']);
const excludedAdmin=new Set(['iamRole','iamLookup']); // R1 has exact trust/role endpoints
for(const [path,a] of adminV1Routes){
 if(excludedAdmin.has(a))continue;
 add(path.slice('/_staging/'.length),'adminV1',a,publicAdmin.has(a)?'ordinary':'admin',
 ['rebuild','integrity','incidentAck','contactAck','ratingEpoch'].includes(a),32768,['ingestContact','ingestRating'].includes(a));
}
add('admin/overview','overview',null,'admin');
add('admin/release-prepare','releasePrepare',null,'admin',true);
// Only existing ordinary routes may overlap; mixed, step-up and admin
// routes keep the previous exclusive admission rule.
export const isOrdinaryP22Request=path=>routes.get(path)?.access==='ordinary';
const plain=v=>v&&Object.getPrototypeOf(v)===Object.prototype;
const exact=(v,ks)=>plain(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const sha=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const denied=()=>fail('PUBLISH_DENIED',403);
const proofRequired=()=>fail('IAM_STEP_UP_REQUIRED',403);
const actionOf=(path,requestHash)=>({operation:'P22_PROTECTED',path,requestHash});

// New transport reuses the actual business implementations. No legacy login,
// pool access, security mutations or automatic recovery endpoints are exposed.
export function createP22Application({repository,catalog,rolePublication,stepUp,ownerSubjects,googleAudience,clock,
 sessionKey,store,mediaKey,eventsEnabled=false,driveQuota=null,driveBinding=null,releasePrepare=null}){
 if(typeof repository?.transaction!=='function'||typeof catalog?.actor!=='function'||
  typeof rolePublication?.assertCurrent!=='function'||typeof stepUp?.issue!=='function'||typeof stepUp?.prepare!=='function'||
  typeof store!=='function'||!Buffer.isBuffer(mediaKey)||mediaKey.length<32||!Buffer.isBuffer(sessionKey)||sessionKey.length<32||
  mediaKey.equals(sessionKey)||typeof clock!=='function'||typeof eventsEnabled!=='boolean')throw Error('IAM_P22_APPLICATION_CONFIG');
 function handles(path){return path===stepPath||routes.has(path)&&(routes.get(path).kind!=='releasePrepare'||typeof releasePrepare==='function');}
 function maxBytes(path){const r=routes.get(path);return r?r.max+(r.proof?32768:0):32768;}
 async function authority(c,claims){const a=await catalog.actor(c,claims);if(a.product!=='MASTER'||!['OWNER','ADMIN'].includes(a.role))denied();await rolePublication.assertCurrent(c,claims);return a;}
 async function handle({path,body,claims,rateGate,trustedPeer}){
  if(path===stepPath){
   if(!exact(body,['path','requestHash'])||!handles(body.path)||!routes.get(body.path)?.proof||!sha(body.requestHash))fail('IAM_REQUEST_INVALID',422);
   if(await rateGate.admit('STEPUP_ISSUE',trustedPeer)!==true)fail('IAM_RATE_LIMITED',429);
   await repository.transaction(async c=>{await lockSecurityRevision(c);await authority(c,claims);});
   return stepUp.issue(claims,actionOf(body.path,body.requestHash));
  }
  const route=routes.get(path);if(!route||!handles(path))fail('NOT_FOUND',404);
  const wrapped=exact(body,['request','proof'])&&plain(body.request);
  const q=wrapped?body.request:body;
  const needsProof=route.proof===true||route.proof==='upload'&&(route.action==='admit'?q.direction==='upload':wrapped);
  if((needsProof||wrapped)&&(!route.proof||!wrapped||!(exact(body.proof,['challengeId','idToken','signature'])||exact(body.proof,['challengeId','signature']))))proofRequired();
  let consume=null,action=null;
  if(needsProof||wrapped){
   if(claims.product!=='MASTER')denied();
   if(await rateGate.admit('STEPUP_COMPLETE',trustedPeer)!==true)fail('IAM_RATE_LIMITED',429);
   action=actionOf(path,digest(q));consume=await stepUp.prepare(claims,action,body.proof);
  }
  const active=new WeakMap();let consumed=false;
  async function check(c,privileged){
   const ctx=active.get(c);if(!ctx)fail('IAM_TRANSACTION_REQUIRED');
   if(privileged&&!ctx.privileged){
    ctx.actor=await authority(c,claims);ctx.privileged=true;
   }else if(!ctx.actor)ctx.actor=await catalog.actor(c,claims);
   if(route.clientOnly&&ctx.actor.role!=='CLIENT')fail('ADMIN_SCOPE_DENIED',403);
   return {...ctx.actor,durableR1:true};
  }
  // SQL authority locks survive the full operation transaction. Exact-action
  // proof is consumed once inside the first actual SQL effect transaction.
  // Routes requiring a proof are single-transaction effects.
  const scoped={
   clock,googleAudience,ownerSubjects:new Set(ownerSubjects),adminV1:true,iamLookupKey:null,
   // Explicitly closed until B03, exact denial writer and archive acceptance.
   childEffectsEnabled:false,
   async transaction(fn){
    if(consume&&consumed)fail('IAM_STEP_UP_REUSE_DENIED',403);
    const out=await repository.transaction(async c=>{
     const ctx={actor:null,privileged:false};active.set(c,ctx);
     try{
      const privileged=route.access==='admin'||!!consume;
      if(privileged||route.access==='mixed')await lockSecurityRevision(c);
      else {
       const r=(await c.query("SELECT recovery_status FROM p22_stage26.iam_security_state WHERE scope='global' FOR SHARE")).rows;
       if(r.length!==1||r[0].recovery_status!=='READY')fail('IAM_RECOVERY_CLOSED');
      }
      await check(c,privileged);
      if(consume&&await consume(c,claims,action)!==true)proofRequired();
      const result=await fn(c);
      if(ctx.privileged)await authority(c,claims); // fresh authority after any I/O
      return result;
     }finally{active.delete(c);}
    });
    if(consume)consumed=true;
    return out;
   },
   async session(sid,c){if(sid!==claims.sid)fail('AUTH_REQUIRED',401);return check(c,route.access==='admin'||!!consume);},
   async lockedSession(sid,c){return this.session(sid,c);},
   catalogSnapshot(c,head){return PostgresRepository.prototype.catalogSnapshot.call(this,c,head);},
   commitCatalogSnapshot(c,snapshot){return PostgresRepository.prototype.commitCatalogSnapshot.call(this,c,snapshot);},
   commitCatalogMutation(c,snapshot,expected,options){return PostgresRepository.prototype.commitCatalogMutation.call(this,c,snapshot,expected,options);},
   commitCatalogSnapshotWithProjection(c,snapshot,args){return PostgresRepository.prototype.commitCatalogSnapshotWithProjection.call(this,c,snapshot,args);},
   readCatalogProjectionCompanion(c,head){return PostgresRepository.prototype.readCatalogProjectionCompanion.call(this,c,head);},
   catalogProjectionSources(c,snapshot,options){return PostgresRepository.prototype.catalogProjectionSources.call(this,c,snapshot,options);},
   projectionEditorialCovers(c,actor,editorial){return PostgresRepository.prototype.projectionEditorialCovers.call(this,c,actor,editorial);},
   assertProjectionPublicationPins(c,snapshot,baseHead,projectionHead,facts,source){return PostgresRepository.prototype.assertProjectionPublicationPins.call(this,c,snapshot,baseHead,projectionHead,facts,source);},
   assertProjectionRegisteredMedia(c,files){return PostgresRepository.prototype.assertProjectionRegisteredMedia.call(this,c,files);},
   assertProjectionCoverBinding(c,actor,binding){return PostgresRepository.prototype.assertProjectionCoverBinding.call(this,c,actor,binding);},
   async assertCatalogProjectionWriter(c){
    // Reuse the actual request-bound transaction, role document and consumed
    // exact-action proof; never accept an enable flag or client assertion.
    const ctx=active.get(c);
    if(!ctx?.privileged||!consume||!route.proof)proofRequired();
    await authority(c,claims);
   },
   event(c,key,version,payload){return PostgresRepository.prototype.event.call(this,c,key,version,payload);},
   inject(){}, // no failure injection in application composition
  };
  scoped.r1=createR1Operations({claims,clock,resolveChild:(c,p)=>content.resolveChildBinding(c,p),guardUpload:async(c,a)=>{
   if(!active.has(c)||a.product!=='MASTER'||!['OWNER','ADMIN'].includes(a.role))denied();
   if(route.proof==='upload'&&!consume)proofRequired();
   // Only admin/mixed routes can obtain upload authority. Ordinary download
   // paths cannot upgrade a shared SQL security lock to a writer.
   if(route.access==='ordinary')denied();
   await check(c,true);
  }});
  if(route.kind==='releasePrepare'){
   if(!exact(q,['operationId','commitSha'])||
    typeof q.operationId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(q.operationId)||
    typeof q.commitSha!=='string'||!/^[a-f0-9]{40}$/.test(q.commitSha))fail('IAM_REQUEST_INVALID',422);
   await scoped.transaction(async c=>{
    const actor=await scoped.session(claims.sid,c);
    if(actor.role!=='OWNER')denied();
   });
   return releasePrepare(claims,q);
  }
  const gate=new PackageAdmission(scoped,{requireCommittedMedia:true});
  const media=new PackageMedia(gate,store,mediaKey),capsules=new CapsuleJobs(scoped,store),content=new ContentV2(scoped,gate,store);
  gate.v2=content;
  const courses=new CourseApi(scoped,gate,{capsuleJobs:capsules,contentV2:content});
  const admin=new AdminV1(scoped,{key:sessionKey,eventsEnabled,iamWritesEnabled:false,driveQuota,driveBinding});
  switch(route.kind){
   case 'publish':return PostgresRepository.prototype.publish.call(scoped,claims,q,{committedMedia:true,capsuleProofs:capsules});
   case 'metadata':return PostgresRepository.prototype.editPublicMetadata.call(scoped,claims,q,{apply:route.action,previewKey:sessionKey});
   case 'metadataBatch':return (q?.schemaVersion===2?editProjectionMetadataBatch:editMetadataBatch)(scoped,claims,q,{apply:route.action,previewKey:sessionKey});
   case 'course':return courses.handle(claims,route.action,q);
   case 'completion':return content.completion(claims,route.action,q);
   case 'content':
    if(route.action==='capabilities'){
     if(!fields(q,'scope')||q.scope!=='client:public')fail('SCOPE_DENIED',403);
     return scoped.transaction(async()=>({capabilities:[capability,'p22.courses.v2']}));
    }
    return content.handle(claims,route.action,q);
   case 'capsule':return capsules.handle(claims,route.action,q);
   case 'transfer':
    if(route.action==='admit')return gate.admit(claims,q);
    if(route.action==='file')return gate.authorizeFile(claims,q);
    return gate.lookup(claims,q,{cancel:route.action==='cancel'});
   case 'media':return media.handle(claims,route.action,q);
   case 'overview':return new StagingAdmin(scoped).overview(claims,q);
   case 'adminV1':return admin.handle(claims,route.action,q);
   default:fail('NOT_FOUND',404);
  }
 }
 return Object.freeze({handles,maxBytes,handle});
}
