import {inspectE0,migrateE0} from './e0_postgres.mjs';
import {emptyGreenfieldNamespace,readGreenfieldIamSql,assertVirginTarget,assertGreenfieldTriggers,greenfieldBaseProfile,greenfieldReceipt,saveGreenfieldReceipt} from '../research/iam/greenfield_target.mjs';
import {randomUUID} from 'node:crypto';
import {probeSchema,readMigration,schemaProfile,verifySchemaTarget} from '../core/schema_profile.mjs';
import {digest,validateSnapshot,buildCatalogProjectionV2,catalogProjectionCompanion,
 catalogProjectionCompanionKey,verifyCatalogProjectionRows,verifyCatalogProjectionSourceV2} from '../core/contracts.mjs';
import {catalogProjectionFacts,capsuleProjectionCardModels} from '../core/capsule_models.mjs';
import {inspectMeta,blobFile} from '../core/capsule_meta_v2.mjs';
import {fail,checkSession} from '../core/security.mjs';
import {identifier,transferDescriptor,packageManifest,packageMediaReceiptKey} from '../core/package_manifest.mjs';
import {catalogMetadataFields,matchesMetadataPreview,metadataProjection,parseMetadataEdit,projectMetadataEdit,projectionMetadataSource,qualifiedProjectionSource,projectionRefKey} from '../core/catalog_metadata.mjs';
import {recordAccount,recordCourseLineage} from './admin_facts.mjs';
const number=v=>Number(v);
const catalogContentHash=({schemaVersion,scope,items})=>digest({schemaVersion,scope,items});
export class PostgresRepository {
 constructor(pool,{clock=()=>Math.floor(Date.now()/1000),inject=()=>{},googleAudience=null,ownerSubjects=[],syntheticOwner=null,adminV1=false,iamLookupKey=null,expectedDatabase}={}) {
  Object.assign(this,{pool,clock,inject,googleAudience,syntheticOwner,adminV1,iamLookupKey,expectedDatabase});
  this.ownerSubjects = new Set(ownerSubjects);
 }
 inspectE0(){return inspectE0(this.pool);}
 migrateE0(approvedCounts,options){return migrateE0(this,approvedCounts,options);}
 async migrate({driveVault=false,packageAdmission=false,packageMedia=false,capsulesV2=false,adminV1=false,greenfield=null} = {}) {
  // Internal R1 first-start only. Legacy HTTP migration cannot select this.
  const nativeReceipt=greenfield===null?null:greenfieldReceipt(greenfield);
  if(nativeReceipt!==null&&(!this.expectedDatabase||nativeReceipt.database!==this.expectedDatabase))fail('IAM_GREENFIELD_CONFIG');
  if(nativeReceipt!==null)adminV1=true;
  const profile=nativeReceipt!==null?greenfieldBaseProfile():schemaProfile({driveVault,packageAdmission,packageMedia,capsulesV2,adminV1});
  const sql=await Promise.all(profile.map(readMigration));
  const iam=nativeReceipt!==null?await readGreenfieldIamSql():[];
  return this.transaction(async client => {
   await verifySchemaTarget(client,this.expectedDatabase);
   await client.query('SELECT pg_advisory_xact_lock(2726001)');
   if(nativeReceipt!==null&&!await emptyGreenfieldNamespace(client))fail('IAM_GREENFIELD_NOT_VIRGIN');
   for (const migration of sql) await client.query(migration);
   if(nativeReceipt!==null){
    // Migration 001 has a database-wide trigger name check. After a clean
    // namespace preparation, the retired table may still carry that name.
    await client.query(`DO $$
    BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger
        WHERE tgrelid='p22_stage26.snapshots'::regclass
        AND tgname='p22_stage26_immutable') THEN
      CREATE TRIGGER p22_stage26_immutable BEFORE UPDATE OR DELETE ON p22_stage26.snapshots
       FOR EACH ROW EXECUTE FUNCTION p22_stage26.prevent_snapshot_mutation();
     END IF;
    END $$`);
   }
   if (adminV1) await client.query(`INSERT INTO p22_stage26.admin_tracking VALUES('client:public',$1)
    ON CONFLICT DO NOTHING`,[this.clock()*1000]);
   const observed=await probeSchema(client,profile);
   if (!observed.compatible) fail('SCHEMA_PROFILE_INCOMPATIBLE');
   if(nativeReceipt!==null){
    for(const migration of iam)await client.query(migration);
    await assertVirginTarget(client);
    await assertGreenfieldTriggers(client);
    // 010 intentionally removes only the empty legacy installation UID.
    const old=(await client.query("SELECT 1 FROM information_schema.columns WHERE table_schema='p22_stage26' AND table_name='installations' AND column_name='uid'")).rows;
    if(old.length)fail('IAM_R1_INVENTORY_MISMATCH');
    await saveGreenfieldReceipt(client,nativeReceipt);
    await assertVirginTarget(client,{nativeReceipt});
   }
   return observed;
  }, {applyFailureInjection: false});
 }
 async transaction(fn, {applyFailureInjection = true,onSettlement=null,readOnly=false} = {}) {
  if(typeof readOnly!=='boolean')throw Error('SQL_TRANSACTION_MODE_INVALID');
  const c=await this.pool.connect();let commitAttempted=false,committed=false;
  try {
   await c.query(readOnly?'BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY':'BEGIN ISOLATION LEVEL SERIALIZABLE');
   const r=await fn(c);if(applyFailureInjection)await this.inject('beforeCommit');
   commitAttempted=true;await c.query('COMMIT');committed=true;
   onSettlement?.('COMMITTED');
   if(applyFailureInjection)await this.inject('afterCommit');return r;
  }catch(e){
   let rolledBack=false;try{await c.query('ROLLBACK');rolledBack=true;}catch{}
   if(!committed)onSettlement?.(!commitAttempted&&rolledBack?'ROLLED_BACK':'UNKNOWN');
   throw e;
  }finally{c.release();}
 }
 async event(c,key,version,payload){await c.query('INSERT INTO p22_stage26.outbox(key,version,payload) VALUES($1,$2,$3) ON CONFLICT(key,version) DO NOTHING',[key,version,payload]);}
 async restore(verified,iid,requestId,{allowNew=false}={}) {
  const expectedIssuer = this.googleAudience ? 'https://accounts.google.com' : 'urn:alchemist:synthetic-idp';
  const expectedKind = this.googleAudience ? 'google-identity' : 'identity';
  if(verified?.kind!==expectedKind||verified.iss!==expectedIssuer||verified.aud!==(this.googleAudience ?? 'staging26-bootstrap')||
     !Number.isSafeInteger(verified.exp)||verified.exp<=this.clock()||typeof verified.sub!=='string'||!verified.sub||
     typeof iid!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(iid)||
     typeof requestId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(requestId))fail('AUTH_REQUIRED',401);
  return this.transaction(async c=>{
   let u=(await c.query('SELECT uid FROM p22_stage26.identities WHERE issuer=$1 AND subject=$2',[verified.iss,verified.sub])).rows[0];
   let isNew=false;
   if(!u) {
    if(!allowNew)fail('REGISTRATION_DISABLED',403);
    const row=await c.query('INSERT INTO p22_stage26.identities VALUES($1,$2,$3) ON CONFLICT(issuer,subject) DO NOTHING RETURNING uid',[randomUUID(),verified.iss,verified.sub]);
    isNew=row.rows.length===1;
    u=(await c.query('SELECT uid FROM p22_stage26.identities WHERE issuer=$1 AND subject=$2',[verified.iss,verified.sub])).rows[0];
    await c.query('INSERT INTO p22_stage26.authority(uid) VALUES($1) ON CONFLICT DO NOTHING',[u.uid]);
   }
   await c.query('INSERT INTO p22_stage26.installations VALUES($1,$2) ON CONFLICT DO NOTHING',[iid,u.uid]);
   if((await c.query('SELECT uid FROM p22_stage26.installations WHERE iid=$1',[iid])).rows[0].uid!==u.uid)fail('INSTALLATION_OWNER_MISMATCH',403);
   const installation = (await c.query(
    'SELECT blocked,generation FROM p22_stage26.installation_security WHERE iid=$1',[iid])).rows[0];
   if (installation?.blocked) fail('INSTALLATION_BLOCKED',403);
   const generation = installation?.generation ?? 0;
   const role=(await c.query('SELECT role_version FROM p22_stage26.authority WHERE uid=$1',[u.uid])).rows[0];
   await c.query('INSERT INTO p22_stage26.sessions(sid,uid,iid,request_id,expires_at,role_version,scopes,installation_generation) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(uid,iid,request_id) DO NOTHING',[randomUUID(),u.uid,iid,requestId,Math.min(this.clock()+300,verified.exp),role.role_version,JSON.stringify(['client:public']),generation]);
   const r=(await c.query('SELECT sid FROM p22_stage26.sessions WHERE uid=$1 AND iid=$2 AND request_id=$3',[u.uid,iid,requestId])).rows[0];
   const session=await this.session(r.sid,c);if(session.revoked||session.expiresAt<=this.clock())fail('NEW_REQUEST_REQUIRED',409);
   await recordAccount(this,c,u.uid,{isNew,verified});
   await this.event(c,'session:'+session.sid,session.version,session);return session;
  });
 }
 async session(sid,c=this.pool) {
  const r=(await c.query(`SELECT s.*,a.role_version AS current_role_version,a.role,
    a.can_manage_subordinate_roles, identity.issuer, identity.subject,
    (COALESCE(i.blocked,false) OR COALESCE(i.generation,0) <> s.installation_generation) AS installation_denied
    FROM p22_stage26.sessions s JOIN p22_stage26.authority a USING(uid)
    JOIN p22_stage26.identities identity USING(uid)
    LEFT JOIN p22_stage26.installation_security i USING(iid) WHERE sid=$1`,[sid])).rows[0];
  if (!r) return null;
  const validIssuer = r.issuer === (this.googleAudience ? 'https://accounts.google.com' : 'urn:alchemist:synthetic-idp');
  const role = this.googleAudience
   ? this.ownerSubjects.has(r.subject) ? 'OWNER' : r.role === 'OWNER' ? 'CLIENT' : r.role
   : this.syntheticOwner
    ? r.subject === this.syntheticOwner ? 'OWNER' : 'CLIENT'
    : r.role;
  return {sid:r.sid,uid:r.uid,iid:r.iid,expiresAt:number(r.expires_at),roleVersion:number(r.current_role_version),revoked:!validIssuer||r.revoked||r.installation_denied||number(r.role_version)!==number(r.current_role_version),scopes:r.scopes,version:number(r.version),installationGeneration:number(r.installation_generation),role,canManageSubordinateRoles:role==='ADMIN'&&r.can_manage_subordinate_roles};
 }
 async lockedSession(sid,c) {
  // Match the rows changed by revocation, role edits and installation blocks.
  await c.query(`SELECT s.sid FROM p22_stage26.sessions s
   JOIN p22_stage26.authority a USING(uid) JOIN p22_stage26.installations i USING(iid)
   WHERE s.sid=$1 FOR SHARE OF s,a,i`,[sid]);
  return this.session(sid,c);
 }
 async revoke(sid) {return this.transaction(async c=>{
  const r=(await c.query('UPDATE p22_stage26.sessions SET revoked=true,version=version+1 WHERE sid=$1 AND NOT revoked RETURNING version',[sid])).rows[0];
  if(r)await this.event(c,'session:'+sid,number(r.version),await this.session(sid,c));
 });}
 async readPublicCatalog(claims, {scope, snapshotId} = {}) {
  if (scope !== 'client:public') fail('SCOPE_DENIED',403);
  if (snapshotId !== undefined && (typeof snapshotId !== 'string' ||
      !/^sha256-[a-f0-9]{64}$/.test(snapshotId))) {
   fail('INVALID_SNAPSHOT_ID',422);
  }
  return this.transaction(async client => {
   checkSession(await this.session(claims.sid,client),claims,this.clock());
   const current = await client.query(
    'SELECT version,payload FROM p22_stage26.heads WHERE scope=$1',[scope]);
   const row = current.rows[0];
   if (!row) fail('HEAD_UNAVAILABLE',404);
   const head = row.payload;
   if (head.scope !== scope || head.catalogRevision !== number(row.version) ||
       !Number.isSafeInteger(head.catalogRevision) || head.catalogRevision < 1 ||
       !/^[a-f0-9]{64}$/.test(head.snapshotHash ?? '') ||
       head.snapshotId !== 'sha256-' + head.snapshotHash) {
    fail('HEAD_INTEGRITY_FAILURE');
   }
   if (snapshotId === undefined) return head;
   // A stale HEAD must be refreshed. Historical IDs are not a data access grant.
   if (snapshotId !== head.snapshotId) fail('HEAD_CHANGED',409);
   return this.catalogSnapshot(client,head);
  });
 }
 async catalogSnapshot(client,head) {
  const snapshot=(await client.query(
   'SELECT sha,payload FROM p22_stage26.snapshots WHERE id=$1 AND scope=$2',
   [head.snapshotId,head.scope])).rows[0];
  if (!snapshot || snapshot.sha!==head.snapshotHash || digest(snapshot.payload)!==head.snapshotHash ||
      snapshot.payload.scope!==head.scope || snapshot.payload.catalogRevision!==head.catalogRevision) {
   fail('SNAPSHOT_INTEGRITY_FAILURE');
  }
  return snapshot.payload;
 }
 async editPublicMetadata(claims,input,{apply,previewKey}) {
  const q=parseMetadataEdit(input,apply);
  const fingerprint=apply ? digest(q) : null;
  const receiptKey='catalog-metadata:'+claims.sub+':'+q.requestId;
  return this.transaction(async c=>{
   const actor=await this.session(claims.sid,c);
   checkSession(actor,claims,this.clock());
   if (!['OWNER','ADMIN'].includes(actor.role)) fail('PUBLISH_DENIED',403);
   if (apply) {
    const prior=(await c.query('SELECT fingerprint,payload FROM p22_stage26.receipts WHERE key=$1',[receiptKey])).rows[0];
    if (prior) {
     if (prior.fingerprint!==fingerprint) fail('IDEMPOTENCY_CONFLICT',409);
     return prior.payload;
    }
   }
   const current=(await c.query('SELECT version,payload FROM p22_stage26.heads WHERE scope=$1 FOR UPDATE',[q.scope])).rows[0];
   if (number(current?.version)!==q.expectedCatalogRevision) fail('REVISION_CONFLICT',409);
   if (current.payload.scope!==q.scope || current.payload.catalogRevision!==q.expectedCatalogRevision) fail('HEAD_INTEGRITY_FAILURE');
   const previous=await this.catalogSnapshot(c,current.payload);
   const item=previous.items.find(value=>value.contentId===q.contentId && value.revisionId===q.revisionId);
   if (!item) fail('CATALOG_REVISION_NOT_CURRENT',409);
   if ((item.metadataRevisionId ?? null)!==q.expectedMetadataRevisionId) fail('METADATA_REVISION_CONFLICT',409);
   const prepared=projectMetadataEdit(q,actor,item,previewKey);
   if (!apply) return prepared;
   if (!matchesMetadataPreview(q.previewId,prepared.previewId)) fail('METADATA_PREVIEW_CHANGED',409);
   const {metadataRevisionId}=prepared.preview;
   let head=current.payload;
   if (metadataRevisionId!==item.metadataRevisionId) {
    head=await this.commitCatalogMutation(c,{
     ...previous,catalogRevision:q.expectedCatalogRevision+1,createdAt:new Date(this.clock()*1000).toISOString(),
     items:previous.items.map(value=>value===item ? {...item,...q.metadata,metadataRevisionId} : value),
    },current.payload);
   }
   const receipt={source:'authoritative-sql',requestId:q.requestId,contentId:q.contentId,
    revisionId:q.revisionId,metadataRevisionId,head};
   await c.query('INSERT INTO p22_stage26.receipts VALUES($1,$2,$3)',[receiptKey,fingerprint,receipt]);
   return receipt;
  });
 }
 async publish(claims,{requestId,snapshot,expectedRevision,ratingsRevision=null,ratingsSnapshotHash=null},{committedMedia=false,capsuleProofs=null}={}) {
  validateSnapshot(snapshot);
  const top=new Set(['schemaVersion','scope','catalogRevision','createdAt','items']),itemKeys=new Set(['contentId','revisionId','sha256','dependencies','title','byteLength','mime',...(committedMedia?['capsuleRoots','course',...catalogMetadataFields]:[]),...(capsuleProofs?.assertCatalogChange?['capsuleV2']:[])]);
  if(Object.keys(snapshot).some(k=>!top.has(k))||snapshot.items.some(r=>(!committedMedia&&!r.contentId.startsWith('synthetic-'))||Object.keys(r).some(k=>!itemKeys.has(k))||((r.mime!==undefined||r.byteLength!==undefined)&&!transferDescriptor(r))||r.dependencies.some(d=>Object.keys(d).some(k=>!['contentId','revisionId','sha256'].includes(k)))))fail(committedMedia?'INVALID_PUBLICATION':'SYNTHETIC_PUBLIC_SCHEMA_REQUIRED',422);
  if (committedMedia && snapshot.items.some(item => item.capsuleRoots !== undefined &&
      (!identifier(item.contentId) || item.mime !== 'application/zip' || item.revisionId !== item.sha256 ||
       item.dependencies.length !== 0 || !Array.isArray(item.capsuleRoots) || item.capsuleRoots.length < 1 ||
       item.capsuleRoots.length > 64 || new Set(item.capsuleRoots.map(root => root?.type + ':' + root?.logicalId)).size !== item.capsuleRoots.length ||
       item.capsuleRoots.some(root => !root || Object.keys(root).length !== 4 ||
        !['track','module','template'].includes(root.type) || !identifier(root.logicalId) ||
        typeof root.digest !== 'string' || !/^[a-f0-9]{64}$/.test(root.digest) || root.revision !== root.digest)))) {
   fail('INVALID_CAPSULE_SELECTION',422);
  }
  if(snapshot.scope!=='client:public'||!/^[A-Za-z0-9_-]{1,128}$/.test(requestId)||!Number.isSafeInteger(expectedRevision)||expectedRevision<0||
   (ratingsRevision!==null&&(!Number.isSafeInteger(ratingsRevision)||ratingsRevision<1||!/^[a-f0-9]{64}$/.test(ratingsSnapshotHash||'')))||ratingsRevision===null&&ratingsSnapshotHash!==null)fail('INVALID_PUBLICATION',422);
  // A new ratings HEAD cannot be asserted by a caller without verified ratings storage.
  if(ratingsRevision!==null)fail('RATINGS_ADAPTER_REQUIRED',503);
  const fingerprint=digest({snapshot,expectedRevision}),receiptKey=(committedMedia?'catalog-media:':'')+claims.sub+':'+requestId;
  return this.transaction(async c=>{
   const actor=await (capsuleProofs?.assertCatalogChange ? this.lockedSession(claims.sid,c) : this.session(claims.sid,c));
   checkSession(actor,claims,this.clock());
   if(!(committedMedia?['OWNER','ADMIN']:['OWNER','ADMIN','AUTHOR']).includes(actor.role))fail('PUBLISH_DENIED',403);
   if (capsuleProofs) {
    if (!committedMedia) fail('CAPSULE_CAPABILITY_REQUIRES_MEDIA');
    await capsuleProofs.assertSnapshot?.(c,snapshot);
   }
   const oldReceipt=(await c.query('SELECT fingerprint,payload FROM p22_stage26.receipts WHERE key=$1',[receiptKey])).rows[0];
   if(oldReceipt){if(oldReceipt.fingerprint!==fingerprint)fail('IDEMPOTENCY_CONFLICT',409);return oldReceipt.payload;}
   if (committedMedia) {
    for (const item of snapshot.items) {
     const immutable=Object.fromEntries(Object.entries(item).filter(([key])=>key!=='title' && !catalogMetadataFields.includes(key)));
     const reference=[item.contentId,item.revisionId,digest(immutable)];
     await c.query('INSERT INTO p22_stage26.catalog_media_revisions VALUES($1,$2,$3) ON CONFLICT DO NOTHING',reference);
     const matched=(await c.query('SELECT 1 FROM p22_stage26.catalog_media_revisions WHERE content_id=$1 AND revision_id=$2 AND fingerprint=$3',reference)).rows[0];
     if (!matched) fail('CATALOG_MEDIA_REVISION_CONFLICT',409);
     if (item.mime!==undefined) {
      const binary=(await c.query('SELECT 1 FROM p22_stage26.published_media WHERE content_id=$1 AND revision_id=$2 AND sha256=$3 AND byte_length=$4 AND mime=$5',
       [item.contentId,item.revisionId,item.sha256,item.byteLength,item.mime])).rows[0];
      if (!binary) fail('PACKAGE_MEDIA_NOT_COMMITTED',409);
     }
    }
   }
   const current=(await c.query('SELECT * FROM p22_stage26.heads WHERE scope=$1 FOR UPDATE',[snapshot.scope])).rows[0];
   const contentHash=catalogContentHash(snapshot);
   if(current?.content_hash===contentHash){await c.query('INSERT INTO p22_stage26.receipts VALUES($1,$2,$3)',[receiptKey,fingerprint,current.payload]);return current.payload;}
   if(number(current?.version||0)!==expectedRevision||snapshot.catalogRevision!==expectedRevision+1)fail('REVISION_CONFLICT',409);
   if (committedMedia) {
    const previous=current ? (await this.catalogSnapshot(c,current.payload)).items : [];
    const byId=new Map(previous.map(item=>[item.contentId,item]));
    if (capsuleProofs?.assertCatalogChange) await capsuleProofs.assertCatalogChange(c,snapshot,byId,actor);
    for (const item of snapshot.items) {
     const prior=byId.get(item.contentId);
     if ((item.course!==undefined || prior?.course!==undefined) &&
         (!item.course || !prior?.course || prior.revisionId!==item.revisionId ||
          digest(prior.course)!==digest(item.course) ||
          digest(prior.dependencies)!==digest(item.dependencies) || prior.sha256!==item.sha256 ||
          prior.title!==item.title || item.mime!==undefined || item.capsuleRoots!==undefined)) {
      fail('COURSE_PUBLICATION_REQUIRED',409);
     }
     if (digest(metadataProjection(item))!==digest(metadataProjection(prior?.revisionId===item.revisionId ? prior : null))) {
      fail('METADATA_CAS_REQUIRED',409);
     }
    }
   }
   const head=await this.commitCatalogMutation(c,snapshot,current?.payload??null);
   await c.query('INSERT INTO p22_stage26.receipts VALUES($1,$2,$3)',[receiptKey,fingerprint,head]);
   return head;
  });
 }
 async commitCatalogSnapshot(c,snapshot) {
  const hash=digest(snapshot),id='sha256-'+hash;
  await c.query('INSERT INTO p22_stage26.snapshots VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[id,snapshot.scope,hash,snapshot]);
  const readback=(await c.query('SELECT payload FROM p22_stage26.snapshots WHERE id=$1',[id])).rows[0];
  if(digest(readback.payload)!==hash)fail('HASH_MISMATCH',422);
  const head={scope:snapshot.scope,catalogRevision:snapshot.catalogRevision,snapshotId:id,snapshotHash:hash,schemaVersion:snapshot.schemaVersion,createdAt:snapshot.createdAt};
  if(!head.createdAt||!Number.isFinite(Date.parse(head.createdAt)))fail('INVALID_DATE',422);
  await c.query('INSERT INTO p22_stage26.heads VALUES($1,$2,$3,$4) ON CONFLICT(scope) DO UPDATE SET version=excluded.version,content_hash=excluded.content_hash,payload=excluded.payload',[head.scope,head.catalogRevision,catalogContentHash(snapshot),head]);
  await this.inject('afterHeadBeforeOutbox');
  await this.event(c,'head:'+head.scope,head.catalogRevision,head);
  return head;
 }
 // C-B/A: all five canonical producers use this single coordinator.
 // Before first qualified v2 publication legacy v1 remains unchanged. Once
 // a companion exists, it must never be dropped on a subsequent mutation.
 // This is a source binding, not permission to seed or serve a v2 catalog.
 async commitCatalogMutation(c,snapshot,expectedBaseHead,{edit=null,editorial=null,expectedProjectionId=undefined,verifiedCovers=new Map(),carriedCourses=new Map()}={}) {
  const old=(await c.query('SELECT version,payload FROM p22_stage26.heads WHERE scope=$1 FOR UPDATE',[snapshot.scope])).rows[0];
  if(expectedBaseHead===undefined||digest(old?.payload??null)!==digest(expectedBaseHead)||
     old&&Number(old.version)!==old.payload.catalogRevision||
     snapshot.catalogRevision!==Number(old?.version??0)+1)fail('REVISION_CONFLICT',409);
  const prior=old?await this.readCatalogProjectionCompanion(c,old.payload):null;
  const finishLineage=async head=>{
   if(this.r1){
    const previous=old?await this.catalogSnapshot(c,old.payload):null;
    await recordCourseLineage(c,head,snapshot,previous);
   }
   return head;
  };
  if(!prior){
   if(editorial&&!edit)fail('PROJECTION_INITIAL_SOURCE_REQUIRED',409);
   // Immutable v2 history is a fence: a missing current companion is not
   // permission to downgrade to v1 after a previous companion publication.
   const history=(await c.query("SELECT 1 FROM p22_stage26.snapshots WHERE scope=$1 AND payload->>'schemaVersion'='2' LIMIT 1",[snapshot.scope])).rows[0];
   if(history)fail('PROJECTION_COMPANION_REQUIRED',409);
   if(!edit)return finishLineage(await this.commitCatalogSnapshot(c,snapshot));
   if(edit.expectedProjectionId!==null||!old)fail('PROJECTION_BASE_CHANGED',409);
  }
  if(edit&&edit.expectedProjectionId!==(prior?.head.snapshotId??null)||
     editorial&&expectedProjectionId!==prior?.head.snapshotId)fail('PROJECTION_BASE_CHANGED',409);
  if(typeof this.assertCatalogProjectionWriter!=='function')fail('PROJECTION_WRITER_REQUIRED',403);
  await this.assertCatalogProjectionWriter(c);
  const previous=await this.catalogSnapshot(c,old.payload);
  const qualified=!prior||editorial!==null;
  const facts=await this.catalogProjectionSources(c,snapshot,{cardModels:qualified});
  const source=qualified?qualifiedProjectionSource(previous,snapshot,facts,prior?.snapshot??null,
   editorial??{cards:edit.cards,coverBindings:edit.coverBindings},
   prior?.snapshot.categories??edit.categories,verifiedCovers,carriedCourses):
   projectionMetadataSource(previous,snapshot,facts,prior.snapshot,edit,verifiedCovers);
  // Known existing deny keys must be checked under the existing R1 writer
  // fence. Unknown course/nested-node disclosure is separately held at read;
  // an internal companion does not grant those rights.
  if(typeof this.assertProjectionPublicationPins==='function')
   await this.assertProjectionPublicationPins(c,snapshot,expectedBaseHead,prior?.head??null,facts,source);
  else if(qualified)fail('PROJECTION_WRITER_REQUIRED',403);
  const result=await this.commitCatalogSnapshotWithProjection(c,snapshot,{expectedBaseHead,...source});
  return finishLineage(result.baseHead);
 }
 async assertProjectionPublicationPins(c,snapshot,baseHead,projectionHead,facts,source){
  const snapshots=[baseHead?.snapshotHash,projectionHead?.snapshotHash,digest(snapshot)].filter(Boolean);
  const roots=snapshot.items.filter(i=>i.capsuleV2&&!i.course).map(i=>i.sha256);
  const blobs=[...facts.files,...source.coverFiles].map(f=>f.sha256);
  const denied=(await c.query("SELECT 1 FROM p22_stage26.iam_content_denials WHERE (pin_kind='SNAPSHOT' AND pin_hash=ANY($1::text[])) OR (pin_kind='ROOT' AND pin_hash=ANY($2::text[])) OR (pin_kind='BLOB' AND pin_hash=ANY($3::text[])) LIMIT 1",
   [snapshots,roots,blobs])).rows[0];
  if(denied)fail('IAM_CONTENT_SECURITY_DENIED',403);
 }
 async projectionEditorialCovers(c,actor,editorial){
  const covers=new Map();
  for(const binding of editorial.coverBindings){
   covers.set(projectionRefKey(binding.ref),await this.assertProjectionCoverBinding(c,actor,binding));
  }
  return covers;
 }
 // Exact current R1 upload proof and registered image descriptor. The
 // editorial request is not an entitlement, a provider locator or proof.
 async assertProjectionCoverBinding(c,actor,binding) {
  if(actor?.product!=='MASTER'||!['OWNER','ADMIN'].includes(actor.role)||
     typeof this.r1?.assertUpload!=='function')fail('PROJECTION_COVER_AUTHORITY_REQUIRED',403);
  const f=binding.source,op=binding.operationId;
  if(!identifier(op)||op.startsWith('p22-v2-')||
     binding.receiptId!==packageMediaReceiptKey(actor,op))fail('PROJECTION_COVER_PROOF_REQUIRED',409);
  const bound=await this.r1.assertUpload(c,actor,op);
  const packet=(await c.query('SELECT * FROM p22_stage26.package_admissions WHERE (uid,iid,operation_id)=($1,$2,$3) FOR SHARE',[actor.uid,actor.iid,op])).rows[0];
  if(!packet||packet.cancelled||packet.direction!=='upload'||packet.manifest?.direction!=='upload'||
     packet.manifest.operationId!==op||packet.manifest_hash!==bound?.manifestHash||
     bound.planHash!==null||packet.manifest.manifestHash!==packet.manifest_hash||
     packageManifest(packet.manifest).fingerprint!==packet.fingerprint||
     !packet.manifest.manifest.files.some(file=>digest(file)===digest(f)))fail('PROJECTION_COVER_PROOF_REQUIRED',409);
  const receipt=(await c.query('SELECT fingerprint,payload FROM p22_stage26.receipts WHERE key=$1',[binding.receiptId])).rows[0];
  const wanted={receiptId:binding.receiptId,operationId:op,manifestHash:packet.manifest_hash,
   direction:'upload',files:packet.manifest.manifest.files.length,verified:true};
  if(!receipt||receipt.fingerprint!==packet.manifest_hash||digest(receipt.payload)!==digest(wanted))
   fail('PROJECTION_COVER_PROOF_REQUIRED',409);
  const media=(await c.query('SELECT drive_file_id FROM p22_stage26.published_media WHERE content_id=$1 AND revision_id=$2 AND sha256=$3 AND byte_length=$4 AND mime=$5',
   [f.contentId,f.revisionId,f.sha256,f.byteLength,f.mime])).rows[0];
  if(!media||!/^[A-Za-z0-9_-]{1,180}$/.test(media.drive_file_id??''))fail('PROJECTION_COVER_UNREGISTERED',409);
  // Existing BLOB denial vocabulary only; no node/ancestor grant is
  // derived from an image upload. The R1 writer holds the security fence.
  const denied=(await c.query("SELECT 1 FROM p22_stage26.iam_content_denials WHERE pin_kind='BLOB' AND pin_hash=$1 LIMIT 1",[f.sha256])).rows[0];
  if(denied)fail('IAM_CONTENT_SECURITY_DENIED',403);
  return {sha256:f.sha256,byteLength:f.byteLength,mime:f.mime};
 }
 // C-B A1 internal candidate. Caller retains qualified producer authority
 // and the existing serializable transaction. Raw commit is used exactly
 // once below, not recursively through the public mutation coordinator.
 async catalogProjectionSources(c,snapshot,{cardModels=false,preparedMeta=null}={}) {
  const metas=new Map();
  for(const item of snapshot.items){
   if(item.course)continue;
   if(!item.capsuleV2)fail('PROJECTION_SOURCE_UNRESOLVED',409);
   const pin=[snapshot.scope,item.contentId,item.revisionId];
   // Only the read-only cascade reconstruction may supply its verified
   // prepared META. Commit re-reads the actual immutable SQL row.
   const prepared=preparedMeta?.contentId===item.contentId;
   const row=prepared?{sha256:digest(preparedMeta),closure_hash:preparedMeta.closureHash,payload:preparedMeta}:
    (await c.query('SELECT sha256,closure_hash,payload FROM p22_stage26.v2_meta WHERE scope=$1 AND content_id=$2 AND revision_id=$3',pin)).rows[0];
   if(!row||row.sha256!==item.sha256||row.closure_hash!==item.capsuleV2.closureHash||
      digest(row.payload)!==row.sha256)fail('PROJECTION_META_INTEGRITY',409);
   const m=row.payload;
   const verified=inspectMeta(snapshot.scope,item.contentId,{title:m.title,manifest:m.manifest,files:m.files});
   if(digest(verified.payload)!==digest(m)||verified.pin.revisionId!==item.revisionId||
      verified.pin.sha256!==item.sha256||verified.pin.closureHash!==row.closure_hash)
    fail('PROJECTION_META_INTEGRITY',409);
   if(!prepared){
    const refs=(await c.query('SELECT r.sha256,r.byte_length,b.mime,b.byte_length AS blob_length,b.lease FROM p22_stage26.v2_blob_refs r JOIN p22_stage26.v2_blobs b ON b.scope=r.scope AND b.sha256=r.sha256 WHERE r.scope=$1 AND r.content_id=$2 AND r.revision_id=$3 ORDER BY r.sha256',pin)).rows;
    if(refs.some(r=>r.lease||Number(r.blob_length)!==Number(r.byte_length))||
       digest(refs.map(r=>({sha256:r.sha256,byteLength:Number(r.byte_length),mime:r.mime})))!==digest(m.files))
     fail('PROJECTION_META_INTEGRITY',409);
   }else for(const f of m.files){
    const blob=(await c.query('SELECT byte_length,mime,lease FROM p22_stage26.v2_blobs WHERE scope=$1 AND sha256=$2',
     [snapshot.scope,f.sha256])).rows[0];
    if(!blob||blob.lease||Number(blob.byte_length)!==f.byteLength||blob.mime!==f.mime)
     fail('PROJECTION_MEDIA_UNREGISTERED',409);
   }
   for(const f of m.files){
    const alias=blobFile(f);
    const stored=(await c.query('SELECT drive_file_id FROM p22_stage26.published_media WHERE content_id=$1 AND revision_id=$2 AND sha256=$3 AND byte_length=$4 AND mime=$5',
     [alias.contentId,alias.revisionId,f.sha256,f.byteLength,f.mime])).rows[0];
    if(!stored||!/^[A-Za-z0-9_-]{1,180}$/.test(stored.drive_file_id??''))fail('PROJECTION_MEDIA_UNREGISTERED',409);
   }
   metas.set(item.contentId,m);
  }
  const facts=catalogProjectionFacts(snapshot,metas);
  if(!cardModels)return facts;
  const models=new Map();
  const add=model=>{
   const k=projectionRefKey(model.ref);
   if(models.has(k)&&digest(models.get(k))!==digest(model))fail('PROJECTION_MODEL_SOURCE_CONFLICT',409);
   models.set(k,model);
  };
  for(const meta of metas.values())capsuleProjectionCardModels(meta.manifest,meta.files).forEach(add);
  for(const item of snapshot.items.filter(i=>i.course)){
   const root=facts.items.find(r=>r.contentId===item.contentId);
   if(!root)fail('PROJECTION_MODEL_SOURCE_CONFLICT',409);
   add({ref:root.node,title:item.course.title,description:item.course.description,durationMs:null});
  }
  return {...facts,cardModels:models};
 }
 async assertProjectionRegisteredMedia(c,files) {
  for(const f of files){
   const rows=(await c.query('SELECT byte_length,mime,drive_file_id FROM p22_stage26.published_media WHERE sha256=$1',[f.sha256])).rows;
   if(!rows.length||rows.some(r=>Number(r.byte_length)!==f.byteLength||r.mime!==f.mime||
      !/^[A-Za-z0-9_-]{1,180}$/.test(r.drive_file_id??'')))fail('PROJECTION_MEDIA_UNREGISTERED',409);
  }
 }
 async commitCatalogSnapshotWithProjection(c,snapshot,{expectedBaseHead,cards,categories,coverFiles}) {
  validateSnapshot(snapshot);
  const old=(await c.query('SELECT version,payload FROM p22_stage26.heads WHERE scope=$1 FOR UPDATE',[snapshot.scope])).rows[0];
  if(expectedBaseHead===undefined||
     digest(old?.payload??null)!==digest(expectedBaseHead)||
     old&&Number(old.version)!==old.payload.catalogRevision||
     snapshot.catalogRevision!==Number(old?.version??0)+1)fail('REVISION_CONFLICT',409);
  if(old)await this.catalogSnapshot(c,old.payload);
  const hash=digest(snapshot);
  const predicted={scope:snapshot.scope,catalogRevision:snapshot.catalogRevision,
   snapshotId:'sha256-'+hash,snapshotHash:hash,schemaVersion:1,createdAt:snapshot.createdAt};
  const facts=await this.catalogProjectionSources(c,snapshot);
  const next=buildCatalogProjectionV2(predicted,snapshot,facts,{cards,categories,coverFiles});
  await this.assertProjectionRegisteredMedia(c,next.snapshot.files);
  // Exactly one existing canonical v1 HEAD/snapshot/outbox mutation. Any
  // later failure must propagate through the caller's transaction rollback.
  const baseHead=await this.commitCatalogSnapshot(c,snapshot);
  if(digest(baseHead)!==digest(predicted))fail('PROJECTION_BASE_MISMATCH',409);
  const h=next.head,receipt=catalogProjectionCompanion(baseHead,h);
  await c.query('INSERT INTO p22_stage26.snapshots VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
   [h.snapshotId,h.scope,h.snapshotHash,next.snapshot]);
  await c.query('INSERT INTO p22_stage26.receipts VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
   [receipt.key,receipt.fingerprint,receipt.payload]);
  const result=await this.readCatalogProjectionCompanion(c,baseHead);
  if(!result||digest(result.head)!==digest(h)||digest(result.snapshot)!==digest(next.snapshot))
   fail('PROJECTION_COMPANION_CONFLICT',409);
  return {baseHead,head:result.head};
 }
 async readCatalogProjectionCompanion(c,baseHead) {
  const current=(await c.query('SELECT version,payload FROM p22_stage26.heads WHERE scope=$1 FOR SHARE',[baseHead.scope])).rows[0];
  if(!current||Number(current.version)!==baseHead.catalogRevision||
     digest(current.payload)!==digest(baseHead))fail('PROJECTION_BASE_CHANGED',409);
  const readSnapshot=async id=>(await c.query('SELECT id,scope,sha,payload FROM p22_stage26.snapshots WHERE id=$1',[id])).rows[0];
  const baseRow=await readSnapshot(baseHead.snapshotId);
  if(!baseRow||baseRow.scope!==baseHead.scope||baseRow.sha!==baseHead.snapshotHash||
     digest(baseRow.payload)!==baseRow.sha)fail('PROJECTION_BASE_MISMATCH',409);
  const receipt=(await c.query('SELECT key,fingerprint,payload FROM p22_stage26.receipts WHERE key=$1',[catalogProjectionCompanionKey(baseHead)])).rows[0];
  if(!receipt)return null; // Legacy v1-only; never infer or activate a v2 HEAD.
  const row=await readSnapshot(receipt.payload?.snapshotId);
  const result=verifyCatalogProjectionRows(baseHead,baseRow,receipt,row);
  const facts=await this.catalogProjectionSources(c,baseRow.payload);
  verifyCatalogProjectionSourceV2(result.snapshot,facts);
  await this.assertProjectionRegisteredMedia(c,result.snapshot.files);
  return result;
 }
 async pending(limit){return (await this.pool.query("SELECT id,key,version FROM p22_stage26.outbox WHERE state='PENDING' ORDER BY id LIMIT $1",[limit])).rows;}
 async pendingPublicHead() {
  const pending = await this.pool.query(
   `SELECT h.version,h.payload FROM p22_stage26.heads h
     WHERE h.scope = $1 AND EXISTS (
      SELECT 1 FROM p22_stage26.outbox o
      WHERE o.key = $2 AND o.state = 'PENDING' AND o.version <= h.version)`,
   ['client:public','head:client:public']);
  const row = pending.rows[0];
  return row ? {version: number(row.version), head: row.payload} : null;
 }
 async acknowledgePublicHead(version) {
  if (!Number.isSafeInteger(version) || version < 1) fail('INVALID_REVISION',422);
  // An old delivery cannot acknowledge a newer committed dirty intent.
  const result = await this.pool.query(
   `UPDATE p22_stage26.outbox SET state = 'DELIVERED'
     WHERE key = $1 AND version <= $2 AND state = 'PENDING'`,
   ['head:client:public',version]);
  return result.rowCount ?? result.affectedRows;
 }
 async attempt(id){await this.pool.query('UPDATE p22_stage26.outbox SET attempts=attempts+1 WHERE id=$1',[id]);}
 async ack(id){await this.pool.query("UPDATE p22_stage26.outbox SET state='DELIVERED' WHERE id=$1",[id]);}
 async latestProjection(key) {
  if(key.startsWith('session:')){const r=await this.session(key.slice(8));return r?{version:r.version,payload:{sid:r.sid,uid:r.uid,iid:r.iid,expiresAt:r.expiresAt,roleVersion:r.roleVersion,revoked:r.revoked,scopes:r.scopes}}:null;}
  if(key==='head:client:public'){const r=(await this.pool.query('SELECT version,payload FROM p22_stage26.heads WHERE scope=$1',['client:public'])).rows[0];return r?{version:number(r.version),payload:r.payload}:null;}
  fail('INVALID_PROJECTION_KEY',422);
 }
 async rebuild() {
  return this.transaction(async c=>{
   // Only this dedicated synthetic schema; no provider-wide KV list/purge.
   for(const row of (await c.query('SELECT sid,version FROM p22_stage26.sessions')).rows)
    await c.query("INSERT INTO p22_stage26.outbox(key,version,payload) VALUES($1,$2,$3) ON CONFLICT(key,version) DO UPDATE SET state='PENDING'",['session:'+row.sid,row.version,await this.session(row.sid,c)]);
   for(const row of (await c.query('SELECT scope,version,payload FROM p22_stage26.heads')).rows)
    await c.query("INSERT INTO p22_stage26.outbox(key,version,payload) VALUES($1,$2,$3) ON CONFLICT(key,version) DO UPDATE SET state='PENDING'",['head:'+row.scope,row.version,row.payload]);
  });
 }
}
