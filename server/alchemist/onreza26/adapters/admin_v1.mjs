import {randomUUID} from 'node:crypto';
import {digest,validateSnapshot} from '../core/contracts.mjs';
import {fields,same} from '../core/capsule_meta_v2.mjs';
import {identifier,packageScope} from '../core/package_manifest.mjs';
import {checkSession,fail} from '../core/security.mjs';
import {dayMs,first,iso,limit,nowMs,operationKey,origin,replay,rowMs,saveReceipt} from './admin_facts.mjs';
import {AdminEvents} from './admin_events.mjs';
import {AdminIam} from './admin_iam.mjs';

export const adminV1Routes=new Map([
 ['admin/overview-v1','overview'],['admin/catalog-detail','catalog'],['admin/catalog-integrity','integrity'],
 ['admin/catalog-rebuild','rebuild'],['admin/statistics','statistics'],['admin/diagnostics','diagnostics'],
 ['admin/resources-refresh','resourcesRefresh'],
 ['admin/incident-ack','incidentAck'],['admin/iam-detail','iamDetail'],['admin/iam-lookup','iamLookup'],
 ['admin/iam-role','iamRole'],['admin/contact-list','contactList'],['admin/contact-ack','contactAck'],
 ['admin/ratings-detail','ratingDetail'],['contact/v1/ingest','ingestContact'],['ratings/v1/ingest','ingestRating'],
 ['ratings/v1/read','rating'],['ratings/v1/epoch','ratingEpoch'],
].map(([path,action])=>['/_staging/'+path,action]));
const publicActions=new Set(['ingestContact','ingestRating','rating']);
const eventWrites=new Set(['ingestRating','ingestContact','ratingEpoch']);
const writes=new Set([...eventWrites,'contactAck','iamLookup','iamRole','integrity','rebuild','incidentAck','resourcesRefresh']);
const retryable=new Set(['40001','23505','40P01']);
const nowPeriod={kind:'current'};
const historyPeriod=coverage=>({kind:'since',from:iso(coverage)});
const metric=(value,observedAt,{source=origin,coverage='p22',period=nowPeriod,reasonCode,problem=false}={})=>({
 value,source: value===null?'unavailable':source,scope:packageScope,period,coverage,observedAt,
 state:problem?'problem':value===null?'unavailable':'verified',quality:value===null?'unavailable':'verified',
 ...(reasonCode?{reasonCode}:{}),
});
const unavailable=(at,code)=>metric(null,at,{reasonCode:code});
const partialIncident=(n,at,coverage)=>n?metric(n,at,{coverage,problem:true}):{
 ...metric(null,at,{coverage,reasonCode:'INCIDENT_COVERAGE_PARTIAL'}),
 ...(n===0?{resolvedWithinCoverage:true}:{}),
};
const empty=q=>{if(!fields(q)) fail('ADMIN_REQUEST_INVALID',422);};
const integrityFailure=new Set(['HEAD_INTEGRITY_FAILURE','SNAPSHOT_INTEGRITY_FAILURE','CATALOG_V2_REGISTRY_INVALID',
 'CATALOG_MEDIA_REGISTRY_INVALID','DEPENDENCY_CYCLE','MISSING_EXACT_DEPENDENCY','INVALID_ITEM','UNSUPPORTED_SNAPSHOT']);

const section=(id,metrics)=>({id,metrics,state:Object.values(metrics).some(m=>m.state==='problem')?'problem':
 Object.values(metrics).every(m=>m.state==='verified')?'healthy':'unknown'});

function counts(snapshot) {
 const groups={courses:new Set(),programs:new Set(),modules:new Set(),tracks:new Set()};
 let unclassified=0;
 for(const item of snapshot.items) {
  if(item.course) {groups.courses.add(item.contentId);continue;}
  const root=item.capsuleV2?.roots?.[0]??(item.capsuleRoots?.length===1?item.capsuleRoots[0]:null);
  const group={template:'programs',module:'modules',track:'tracks'}[root?.type];
  if(group&&identifier(root.logicalId)) groups[group].add(root.logicalId);
  else unclassified++;
 }
 return {...Object.fromEntries(Object.entries(groups).map(([k,v])=>[k,v.size])),unclassified,slots:snapshot.items.length};
}

export class AdminV1 {
 constructor(repository,{key,backup=null,eventsEnabled=false,iamWritesEnabled=false,driveQuota=null,driveBinding=null}={}) {
  if(!Buffer.isBuffer(key) || key.length<32) fail('ADMIN_V1_CONFIG_REQUIRED');
  if(driveQuota && (typeof driveBinding!=='string'||!driveBinding)) fail('ADMIN_V1_CONFIG_REQUIRED');
  Object.assign(this,{repository,backup,eventsEnabled,iamWritesEnabled,driveQuota,driveBinding,
   events:new AdminEvents(repository,key),iam:new AdminIam(repository)});
 }

 async #authority(db,claims,action) {
  const actor=await (writes.has(action)?this.repository.lockedSession(claims.sid,db):this.repository.session(claims.sid,db));
  checkSession(actor,claims,this.repository.clock());
  if(!publicActions.has(action)&&!['OWNER','ADMIN'].includes(actor.role)) fail('ADMIN_SCOPE_DENIED',403);
  return actor;
 }

 async handle(claims,action,q) {
  if(eventWrites.has(action)&&!this.eventsEnabled || action==='iamRole'&&!this.iamWritesEnabled) fail('NOT_FOUND',404);
  try {
   if(action==='resourcesRefresh') return await this.#resourceRefresh(claims,q);
   const result=await this.repository.transaction(async db=>{
    const actor=await this.#authority(db,claims,action);
    const now=nowMs(this.repository);
    const tracking=await first(db,'SELECT started_ms FROM p22_stage26.admin_tracking WHERE scope=$1',[packageScope]);
    if(!tracking) fail('ADMIN_V1_MIGRATION_REQUIRED');
    return this.#run(db,actor,action,q,now,Number(tracking.started_ms));
   });
   if(action!=='overview'||!this.backup) return result;
   // Read only the independent authenticated ledger. No provider calls, scheduling, or backup commands.
   let summary;
   try {summary=await this.backup.adminSummary(claims);}
   catch(error) {if(error.status===401||error.status===403) throw error;return result;}
   await this.#authority(this.repository.pool,claims,action);
   result.sections[result.sections.length-1]=this.#backup(summary,result.observedAt);
   return result;
  } catch(error) {
   if(retryable.has(error.code)) fail('ADMIN_CONCURRENT_WRITE',409);
   throw error;
  }
 }

 #run(db,actor,action,q,now,coverage) {
  switch(action) {
   case 'overview': empty(q);return this.#overview(db,actor,now,coverage);
   case 'catalog': empty(q);return this.#catalog(db,now);
   case 'integrity': case 'rebuild': return this.#catalogCommand(db,actor,action,q,now);
   case 'statistics': return this.#statistics(db,actor,q,now,coverage);
   case 'diagnostics': return this.#diagnostics(db,actor,q,now,coverage);
   case 'incidentAck': return this.#ackIncident(db,actor,q,now);
   case 'iamDetail':
    if(!fields(q)&&(!fields(q,'refresh')||q.refresh!==true)) fail('ADMIN_REQUEST_INVALID',422);
    return this.iam.counts(db,now,coverage,{details:true,refresh:q.refresh===true})
     .then(value=>({source:origin,observedAt:iso(now),...value}));
   case 'iamLookup': return this.iam.lookup(db,actor,q);
   case 'iamRole': return this.iam.setRole(db,actor,q);
   case 'contactList': return this.events.contactList(db,actor,q);
   case 'contactAck': return this.events.contactAck(db,actor,q);
   case 'ratingDetail': return this.events.ratingDetail(db,q);
   case 'ingestContact': return this.events.ingestContact(db,actor,q);
   case 'ingestRating': return this.events.ingestRating(db,actor,q);
   case 'rating': return this.events.rating(db,q);
   case 'ratingEpoch': return this.events.ratingEpoch(db,actor,q);
   default: fail('NOT_FOUND',404);
  }
 }

 async #head(db,lock=false) {
  return first(db,'SELECT version,payload FROM p22_stage26.heads WHERE scope=$1'+(lock?' FOR UPDATE':''),[packageScope]);
 }

 async #integrityAt(db) {
  const check=await first(db,`SELECT payload->>'checkedAt' AS stamp FROM p22_stage26.receipts
   WHERE key LIKE 'catalog-integrity:%' AND payload->>'status'='PASS'
   ORDER BY (payload->>'checkedAt') DESC LIMIT 1`);
  return check?.stamp??null;
 }

 async #jobCounts(db,now) {
  const schema=await first(db,"SELECT to_regclass('p22_stage26.capsule_proof_jobs') IS NOT NULL AS enabled");
  if(!schema.enabled) return null;
  return first(db,`SELECT count(*) FILTER(WHERE state IN ('pending','retry') OR
    (state='running' AND lease_until<=$1))::int AS queued,
   count(*) FILTER(WHERE state='running' AND lease_until>$1)::int AS running
   FROM p22_stage26.capsule_proof_jobs WHERE state IN ('pending','retry','running')`,[Math.floor(now/1000)]);
 }

 async #stats(db,uid,from,to) {
  const within=(key)=>`${key} >= $1::bigint AND ${key} < $2::bigint`;
  const values=await first(db,`SELECT
   (SELECT count(*)::int FROM p22_stage26.admin_program_installs WHERE ${within('first_ms')}) AS "confirmedProgramInstalls",
   (SELECT count(*)::int FROM p22_stage26.admin_transfer_facts WHERE direction='upload' AND ${within('received_ms')}) AS uploads,
   (SELECT count(*)::int FROM p22_stage26.admin_transfer_facts WHERE direction='download' AND ${within('received_ms')}) AS downloads,
   (SELECT count(*)::int FROM p22_stage26.admin_rating_events WHERE ${within('received_ms')}) AS "receivedRatings",
   (SELECT count(*)::int FROM p22_stage26.admin_contact_events WHERE kind='OPENED' AND ${within('received_ms')}) AS "contactOpens",
   (SELECT count(*)::int FROM p22_stage26.admin_contact_events WHERE kind='HANDOFF' AND channel='telegram' AND ${within('received_ms')}) AS "telegramHandoffs",
   (SELECT count(*)::int FROM p22_stage26.admin_contact_events WHERE kind='HANDOFF' AND channel='email' AND ${within('received_ms')}) AS "emailHandoffs",
   (SELECT count(*)::int FROM p22_stage26.admin_contact_events e WHERE kind='HANDOFF' AND NOT EXISTS
    (SELECT 1 FROM p22_stage26.admin_contact_ack WHERE event_key=e.event_key AND uid=$3)) AS "unseenContactTransitions"`,[from,to,uid]);
  return values;
 }

 async #statistics(db,actor,q,now,coverage) {
  if(!fields(q,'from','to') || !(q.from===null&&q.to===null ||
    Number.isSafeInteger(q.from)&&Number.isSafeInteger(q.to)&&q.from>=0&&q.to>q.from&&q.to<=now+1&&q.to-q.from<=366*dayMs)) {
   fail('STATISTICS_PERIOD_INVALID',422);
  }
  const from=Math.max(q.from??coverage,coverage),to=q.to??now+1;
  return {source:origin,scope:packageScope,observedAt:iso(now),coverageSince:iso(coverage),
   period:{from,to,requestedFrom:q.from,complete:q.from!==null&&q.from>=coverage},
   ...await this.#stats(db,actor.uid,from,to),activeTransferErrors:(await this.#incidentCounts(db)).transfer,
   transferErrorCoverage:'package-media-gateway-observed-failures',
   installCoverage:'v2-program-and-v1-course-exact-receipts'};
 }

 async #incidentCounts(db) {
  return first(db,`SELECT count(*)::int AS total,
    count(*) FILTER(WHERE kind='CATALOG_INTEGRITY')::int AS catalog,
    count(*) FILTER(WHERE kind='TRANSFER')::int AS transfer
   FROM p22_stage26.admin_incidents WHERE resolved_ms IS NULL`);
 }

 async #overview(db,actor,now,coverage) {
  const at=iso(now),since=historyPeriod(coverage);
  const [head,jobs,inc,iam,stats,integrity]=[
   await this.#head(db),await this.#jobCounts(db,now),await this.#incidentCounts(db),
   await this.iam.counts(db,now,coverage),await this.#stats(db,actor.uid,coverage,now+1),await this.#integrityAt(db),
  ];
  const pending=await first(db,"SELECT count(*)::int AS n FROM p22_stage26.outbox WHERE key=$1 AND state='PENDING'",['head:'+packageScope]);
  const provider=await this.#driveObservation(db,at);
  const programs=await this.#programObservation(db,head,at);
  const old=code=>unavailable(at,code),known=(value,options)=>metric(value,at,options);
  const diary=old('DIARY_AUTHORITY_UNAVAILABLE');
  return {schemaVersion:1,source:origin,scope:packageScope,observedAt:at,updatedAt:at,coverageSince:iso(coverage),
   catalogRevision:head?Number(head.version):null,pendingCatalogProjectionEvents:pending.n,
   sections:[
    section('publications',{activePublications:diary,scheduledPublications:diary,drafts:diary,publicationErrors:diary,showcaseErrors:diary}),
    section('catalog',{programs,drafts:old('LOCAL_DRAFTS_OUTSIDE_SCOPE'),catalogErrors:partialIncident(inc.catalog,at,'sql-catalog-integrity'),
     lastIntegrityCheck:integrity?known(integrity,{coverage:'sql-snapshot-and-registry'}):old('INTEGRITY_NOT_VERIFIED')}),
    section('statistics',{confirmedProgramInstalls:known(stats.confirmedProgramInstalls,{period:since,coverage:'v2-program-and-v1-course-exact-receipts'}),
     receivedRatings:this.eventsEnabled?known(stats.receivedRatings,{period:since}):old('EVENT_INGEST_DISABLED'),
     unseenContactTransitions:stats.unseenContactTransitions||this.eventsEnabled?
      known(stats.unseenContactTransitions,{coverage:'per-admin-acknowledgment',problem:stats.unseenContactTransitions>0}):old('EVENT_INGEST_DISABLED')}),
    section('operations',{queued:jobs?known(jobs.queued,{coverage:'capsule-proof-jobs'}):old('SERVER_QUEUE_UNAVAILABLE'),
     running:jobs?known(jobs.running,{coverage:'capsule-proof-jobs'}):old('SERVER_QUEUE_UNAVAILABLE'),
     activeIncidents:partialIncident(inc.total+(iam.unauthorizedOwnerRows??0),at,
      iam.unauthorizedOwnerRows===null?'catalog-and-transfer-incidents':'catalog-transfer-and-owner-composition')}),
    section('server',{apiAvailability:known('AVAILABLE'),databaseAvailability:known('AVAILABLE'),
     storageAvailability:old('STORAGE_OBSERVATION_UNAVAILABLE'),costs:old('PROVIDER_BILLING_UNAVAILABLE'),
     kv:old('NATIVE_KV_OBSERVATION_UNAVAILABLE'),drive:provider,
     resourceLimits:old('PROVIDER_LIMITS_UNAVAILABLE')}),
    section('users',{registeredAccounts:metric(iam.registeredAccounts,iam.accountsObservedAt,{coverage:'canonical-verified-issuer'}),
     newAccounts48h:iam.newAccounts48h===null?old('ACCOUNT_WINDOW_NOT_COVERED'):
      metric(iam.newAccounts48h,iam.accountsObservedAt,{period:{kind:'rolling',hours:48}}),
     vip:old('VIP_NOT_CONNECTED'),vipNew:old('VIP_NOT_CONNECTED'),
     iamErrors:partialIncident(iam.unauthorizedOwnerRows,at,'configured-owner-composition')}),
    this.#backup(null,at),
   ]};
 }

 async #programObservation(db,head,at) {
  if(!head) return unavailable(at,'CATALOG_HEAD_UNAVAILABLE');
  const value=head.payload;
  if(value?.scope!==packageScope||Number(head.version)!==value.catalogRevision||
   value.snapshotId!=='sha256-'+value.snapshotHash) return unavailable(at,'HEAD_INTEGRITY_FAILURE');
  try {
   const snapshot=await this.repository.catalogSnapshot(db,value);
   if(snapshot.items.length>256) return unavailable(at,'CATALOG_OVERVIEW_LIMIT');
   const {programs,unclassified}=counts(validateSnapshot(snapshot));
   return metric(programs,at,{coverage:'classified-current-head',
    ...(unclassified?{reasonCode:'CATALOG_PROGRAMS_PARTIAL'}:{})});
  } catch {
   return unavailable(at,'CATALOG_HEAD_UNVERIFIED');
  }
 }

 async #driveObservation(db,at) {
  const row=this.driveQuota && await first(db,`SELECT observations,success_ms,error_code
   FROM p22_stage26.admin_drive_observations WHERE binding=$1`,[this.driveBinding]);
  if(!row?.observations) return unavailable(at,row?.error_code??'DRIVE_QUOTA_NOT_COLLECTED');
  const {usedBytes,limitBytes}=row.observations;
  const high=limitBytes!==null && BigInt(limitBytes)>0n && BigInt(usedBytes)*100n>=BigInt(limitBytes)*80n;
  return metric(row.observations,iso(Number(row.success_ms)),{source:'google-drive-about',
   coverage:'provider-account-quota',reasonCode:row.error_code,problem:high});
 }

 async #resourceRefresh(claims,q) {
  const leaseId=randomUUID();
  await this.repository.transaction(async db=>{
   await this.#authority(db,claims,'resourcesRefresh');
   empty(q);
   if(!this.driveQuota) fail('DRIVE_QUOTA_UNAVAILABLE',503);
   const now=nowMs(this.repository);
   const claimed=await first(db,`INSERT INTO p22_stage26.admin_drive_observations(binding,attempt_ms,lease_id,lease_until_ms)
    VALUES($1,$2,$3,$4) ON CONFLICT(binding) DO UPDATE SET
    attempt_ms=excluded.attempt_ms,lease_id=excluded.lease_id,lease_until_ms=excluded.lease_until_ms
    WHERE admin_drive_observations.lease_until_ms<=$2 AND admin_drive_observations.attempt_ms<=$2::bigint-60000
    RETURNING lease_id`,[this.driveBinding,now,leaseId,now+120000]);
   if(!claimed) fail('RESOURCE_REFRESH_NOT_DUE',429);
  });
  let observed=null;
  try {
   const quota=await this.driveQuota();
   const bytes=s=>typeof s==='string' && /^(?:0|[1-9][0-9]{0,19})$/.test(s);
   if(bytes(quota?.usedBytes)&&(quota.limitBytes===null||bytes(quota.limitBytes))) {
    observed={usedBytes:quota.usedBytes,limitBytes:quota.limitBytes};
   }
  } catch { /* Leave the prior verified observation intact. */ }
  return this.repository.transaction(async db=>{
   await this.#authority(db,claims,'resourcesRefresh');
   const now=nowMs(this.repository);
   const updated=await first(db,`UPDATE p22_stage26.admin_drive_observations SET lease_id=NULL,lease_until_ms=0,
    observations=COALESCE($3::jsonb,observations),success_ms=CASE WHEN $3::jsonb IS NULL THEN success_ms ELSE $4 END,
    error_code=CASE WHEN $3::jsonb IS NULL THEN 'DRIVE_QUOTA_UNAVAILABLE' ELSE NULL END
    WHERE binding=$1 AND lease_id=$2 AND lease_until_ms>$4 RETURNING binding`,
   [this.driveBinding,leaseId,observed,now]);
   if(!updated) fail('RESOURCE_REFRESH_STALE',409);
   return {source:origin,refresh:observed?'OBSERVED':'UNAVAILABLE',drive:await this.#driveObservation(db,iso(now))};
  });
 }

 #backup(summary,at) {
  function from(entry) {
   if(!entry) return unavailable(at,'BACKUP_OBSERVATION_UNAVAILABLE');
   const observedAt=Number.isSafeInteger(entry.at)?iso(entry.at):at;
   return metric(entry,observedAt,{source:'verified-backup-ledger',coverage:'p22-private-backup',
    problem:entry.status==='FAIL'||entry.unseen===true});
  }
  return section('backups',{lastBackup:from(summary?.lastBackup),integrity:from(summary?.integrity),
   lastRestoreTest:from(summary?.lastRestoreTest),lastRealRecovery:from(summary?.lastRealRecovery)});
 }

 async #catalog(db,now) {
  const row=await this.#head(db);
  const snapshot=row?await this.repository.catalogSnapshot(db,row.payload):null;
  const at=iso(now), incidents=await this.#incidentCounts(db);
  return {source:origin,scope:packageScope,observedAt:at,head:row?.payload??null,
   catalogErrors:partialIncident(incidents.catalog,at,'sql-catalog-integrity'),
   published:snapshot?counts(snapshot):null,drafts:null,withdrawn:null,lastIntegrityCheck:await this.#integrityAt(db),
   coverage:'current-exact-catalog-head'};
 }

 async #verifyCatalog(db,head) {
  if(!head) fail('CATALOG_HEAD_UNAVAILABLE',404);
  const snapshot=await this.repository.catalogSnapshot(db,head);
  if(snapshot.items.length>256) fail('CATALOG_INTEGRITY_LIMIT',422);
  validateSnapshot(snapshot);
  const schema=await first(db,`SELECT to_regclass('p22_stage26.published_media') IS NOT NULL AS media,
   to_regclass('p22_stage26.v2_meta') IS NOT NULL AS v2`);
  let checked=0,unverified=0;
  for(const item of snapshot.items) {
   if(item.capsuleV2) {
    if(!schema.v2 || !schema.media) fail('CATALOG_V2_REGISTRY_INVALID');
    const base=[packageScope,item.contentId,item.revisionId];
    const row=await first(db,`SELECT sha256,closure_hash,payload FROM p22_stage26.v2_meta
     WHERE (scope,content_id,revision_id)=($1,$2,$3)`,base);
    if(!row||row.sha256!==item.sha256||digest(row.payload)!==item.sha256||
       row.closure_hash!==item.capsuleV2.closureHash||!same(row.payload.roots,item.capsuleV2.roots)) fail('CATALOG_V2_REGISTRY_INVALID');
    const refs=(await db.query(`SELECT r.sha256,r.byte_length,b.mime,m.sha256 AS bound_sha,
     m.byte_length AS bound_length,m.mime AS bound_mime,m.drive_file_id AS bound_id FROM p22_stage26.v2_blob_refs r
     JOIN p22_stage26.v2_blobs b USING(scope,sha256,byte_length)
     LEFT JOIN p22_stage26.published_media m ON (m.content_id,m.revision_id)=('p22-v2-blob-'||r.sha256,r.sha256)
     WHERE (r.scope,r.content_id,r.revision_id)=($1,$2,$3) ORDER BY r.sha256`,base)).rows;
    const valid=refs.every((r,i)=>{
     const file=row.payload.files[i];
     return file&&file.sha256===r.sha256&&file.byteLength===Number(r.byte_length)&&r.bound_sha===r.sha256&&
      file.byteLength===Number(r.bound_length)&&file.mime===r.bound_mime&&file.mime===r.mime&&Boolean(r.bound_id);
    });
    if(!valid||refs.length!==row.payload.files.length) fail('CATALOG_V2_REGISTRY_INVALID');
    checked+=refs.length;
   } else if(item.mime && item.byteLength) {
    if(!schema.media || !await first(db,`SELECT 1 FROM p22_stage26.published_media WHERE
     (content_id,revision_id,sha256,byte_length,mime)=($1,$2,$3,$4,$5)`,
    [item.contentId,item.revisionId,item.sha256,item.byteLength,item.mime])) fail('CATALOG_MEDIA_REGISTRY_INVALID');
    checked++;
   } else if(!item.course) {unverified++;}
  }
  return {catalogRevision:head.catalogRevision,snapshotId:head.snapshotId,items:snapshot.items.length,
   checkedMediaBindings:checked,unverifiedItems:unverified,storageBytesVerified:false};
 }

 async #catalogCommand(db,actor,action,q,now) {
  if(!fields(q,'requestId','expectedSnapshotId')||!identifier(q.requestId)||
    typeof q.expectedSnapshotId!=='string'||!/^sha256-[a-f0-9]{64}$/.test(q.expectedSnapshotId)) fail('CATALOG_COMMAND_INVALID',422);
  const key=operationKey('catalog-'+action,actor,q.requestId),prior=await replay(db,key,q);
  if(prior) return prior;
  await limit(db,actor.uid,'catalog-command',now,4,60000);
  const row=await this.#head(db,true);
  const head=row?.payload;
  if(head?.snapshotId!==q.expectedSnapshotId) fail('HEAD_CHANGED',409);
  let result;
  try {
   if(Number(row.version)!==head.catalogRevision||head.scope!==packageScope||head.snapshotId!=='sha256-'+head.snapshotHash) {
    fail('HEAD_INTEGRITY_FAILURE');
   }
   result=await this.#verifyCatalog(db,head);
  } catch(error) {
   const code=error.code??error.message;
   if(!integrityFailure.has(code)) throw error;
   const existing=await first(db,`SELECT incident_id FROM p22_stage26.admin_incidents WHERE
    kind='CATALOG_INTEGRITY' AND code=$1 AND resolved_ms IS NULL FOR UPDATE`,[code]);
   const incidentId=existing?.incident_id??randomUUID();
   if(existing) await db.query('UPDATE p22_stage26.admin_incidents SET attempts=attempts+1,observed_ms=$2 WHERE incident_id=$1',[incidentId,now]);
   else await db.query(`INSERT INTO p22_stage26.admin_incidents VALUES($1,'CATALOG_INTEGRITY',$2,$3,$3,NULL,1)`,[incidentId,code,now]);
   return saveReceipt(db,key,q,{requestId:q.requestId,checkedAt:iso(now),snapshotId:q.expectedSnapshotId,status:'FAIL',code,incidentId});
  }
  const complete=result.unverifiedItems===0,queued=action==='rebuild'&&complete;
  if(complete) await db.query(`UPDATE p22_stage26.admin_incidents SET resolved_ms=$1
   WHERE kind='CATALOG_INTEGRITY' AND resolved_ms IS NULL`,[now]);
  if(queued) {
   // Current verified SQL HEAD is the supported fallback. Rebuild only its existing projection intent.
   await db.query(`INSERT INTO p22_stage26.outbox(key,version,payload) VALUES($1,$2,$3)
    ON CONFLICT(key,version) DO UPDATE SET state='PENDING',payload=excluded.payload`,
   ['head:'+packageScope,head.catalogRevision,head]);
  }
  return saveReceipt(db,key,q,{requestId:q.requestId,checkedAt:iso(now),
   status:queued?'SQL_FALLBACK_VERIFIED':complete?'PASS':'PARTIAL',projectionQueued:queued,...result});
 }

 async #diagnostics(db,actor,q,now,coverage) {
  if(!fields(q,'limit')||!Number.isInteger(q.limit)||q.limit<1||q.limit>50) fail('DIAGNOSTICS_LIMIT_INVALID',422);
  const items=(await db.query(`SELECT i.incident_id AS "incidentId",kind,code,attempts,opened_ms AS "openedAt",
   observed_ms AS "observedAt",resolved_ms AS "resolvedAt",a.uid IS NOT NULL AS seen FROM p22_stage26.admin_incidents i
   LEFT JOIN p22_stage26.admin_incident_ack a ON a.incident_id=i.incident_id AND a.uid=$1
   ORDER BY (i.resolved_ms IS NULL) DESC,i.observed_ms DESC,i.incident_id LIMIT $2`,
  [actor.uid,q.limit])).rows.map(row=>({...row,openedAt:rowMs(row.openedAt),observedAt:rowMs(row.observedAt),resolvedAt:rowMs(row.resolvedAt)}));
  const queue=await this.#jobCounts(db,now);
  const operations=queue===null?null:(await db.query(`SELECT uid,iid,request_id,state,lease_until,attempts
   FROM p22_stage26.capsule_proof_jobs ORDER BY
   (state IN ('pending','retry','running')) DESC,attempts DESC,uid,iid,request_id LIMIT $1`,[q.limit])).rows
   .map(row=>({operationId:digest(['capsule-proof',row.uid,row.iid,row.request_id]),kind:'CAPSULE_PROOF',
    state:row.state==='running'&&Number(row.lease_until)<=Math.floor(now/1000)?'retry':row.state,attempts:row.attempts}));
  return {schemaVersion:1,source:origin,scope:packageScope,observedAt:iso(now),coverageSince:iso(coverage),
   coverage:'catalog-integrity-package-media-and-capsule-proof-jobs',queue,operations,incidents:items,
   userDataIncluded:false};
 }

 async #ackIncident(db,actor,q,now) {
  if(!fields(q,'requestId','incidentId','observedAt')||!identifier(q.requestId)||
    !identifier(q.incidentId)||!Number.isSafeInteger(q.observedAt)) fail('INCIDENT_ACK_INVALID',422);
  const key=operationKey('incident-ack',actor,q.requestId),prior=await replay(db,key,q);
  if(prior) return prior;
  const row=await first(db,'SELECT observed_ms FROM p22_stage26.admin_incidents WHERE incident_id=$1',[q.incidentId]);
  if(!row||Number(row.observed_ms)!==q.observedAt) fail('INCIDENT_OBSERVATION_CHANGED',409);
  await db.query('INSERT INTO p22_stage26.admin_incident_ack VALUES($1,$2) ON CONFLICT DO NOTHING',[actor.uid,q.incidentId]);
  return saveReceipt(db,key,q,{requestId:q.requestId,incidentId:q.incidentId,acknowledgedAt:now});
 }
}
