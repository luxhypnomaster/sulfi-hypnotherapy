// Read-only continuation of the existing DIRECT provider proof. No cleanup or admission effect.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
const sha=s=>createHash('sha256').update(s).digest('hex');
const hashValue=v=>sha(JSON.stringify(v));
const id=s=>typeof s==='string'&&/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(s)?s:'REDACTED_'+sha(String(s)).slice(0,12);
const qid=s=>'"'+String(s).replaceAll('"','""')+'"';
const count=s=>/^(0|[1-9][0-9]*)$/.test(String(s))?String(s):null;
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)?s:null;
const code=e=>typeof e?.code==='string'&&/^[0-9A-Z]{5}$/.test(e.code)?e.code:typeof e?.message==='string'&&/^IAM_[A-Z0-9_]{1,90}$/.test(e.message)?e.message:'UNKNOWN';
const knownKeys=['iam:greenfield-schema:v1','iam:direct-registry:v1','iam:first-activation:v1'];
const fields=['database','scope','epoch','targetRef','operationId','startupOperationId','installationAuthorizationRef','authorityDigest'];
const status=(ok)=>ok?'PASS':'FAIL';
export async function inspectDirectAdmission(c,{sourceRoot,expected,expectedRole}){
 const errors=[],result={version:1,state:'PARTIAL',errors,readOnly:true};
 result.profileBindingValid=['database','scope','epoch','targetRef'].every(k=>typeof expected?.[k]==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(expected[k]));
 if(!result.profileBindingValid)errors.push({check:'profile_binding',code:'PROFILE_BINDING_INVALID'});
 const load=path=>import(pathToFileURL(join(sourceRoot,path)).href);
 const g=await load('onreza26/research/iam/greenfield_target.mjs');
 const {digest}=await load('onreza26/core/contracts.mjs');
 const {checkDirectHead}=await load('onreza26/research/iam/direct_authority.mjs');
 const contract=JSON.parse(readFileSync(join(sourceRoot,'onreza26/research/iam/SCHEMA_CONTRACT.json'),'utf8'));
 const wanted=contract.migrations.flatMap(m=>m.tables).sort();
 if(wanted.length!==15||new Set(wanted).size!==15)throw Error('DIRECT_AUDIT_CONTRACT');
 // Savepoints isolate unreadable/missing objects; the caller owns the one read-only transaction.
 async function step(name,fn,{predicate=false}={}){
  await c.query('SAVEPOINT p22_audit_read');
  try{const value=await fn();await c.query('RELEASE SAVEPOINT p22_audit_read');return {ok:true,value};}
  catch(e){await c.query('ROLLBACK TO SAVEPOINT p22_audit_read');await c.query('RELEASE SAVEPOINT p22_audit_read');
   const reason=code(e);if(!predicate||!reason.startsWith('IAM_'))errors.push({check:name,code:reason});
   return {ok:false,code:reason};}
 }
 const rows=async(name,sql,params=[])=>{const r=await step(name,async()=> (await c.query(sql,params)).rows);return r.ok?r.value:null;};
 const metadata=await rows('identity',"SELECT current_setting('server_version_num') AS version,current_setting('transaction_read_only')='on' AS readonly,current_database()=$1 AS database_match,current_user=$2 AND session_user=$2 AS role_match",[expected.database,expectedRole]);
 result.connection=metadata?.length===1?{serverVersionNum:count(metadata[0].version),readOnly:metadata[0].readonly===true,databaseMatch:metadata[0].database_match===true,roleMatch:metadata[0].role_match===true}:null;
 if(!result.connection?.readOnly||!result.connection.databaseMatch||!result.connection.roleMatch)errors.push({check:'identity',code:'IDENTITY_NOT_CONFIRMED'});
 const relations=await rows('relations',"SELECT c.relname AS name,c.relkind AS kind FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='p22_stage26' ORDER BY c.relname");
 result.relations=relations?.map(r=>({name:id(r.name),kind:r.kind}))??null;
 const tables=await rows('tables',"SELECT tablename AS name FROM pg_catalog.pg_tables WHERE schemaname='p22_stage26' ORDER BY tablename");
 const names=tables?.map(r=>r.name)??[],has=n=>names.includes(n),actual=names.filter(n=>n.startsWith('iam_')).sort();
 const cols=await rows('columns',"SELECT c.relname AS relation,a.attname AS name,tn.nspname AS type_schema,t.typname AS type,a.atttypmod AS typmod,a.attnotnull AS not_null,a.attidentity AS identity,a.attgenerated AS generated FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace JOIN pg_catalog.pg_type t ON t.oid=a.atttypid JOIN pg_catalog.pg_namespace tn ON tn.oid=t.typnamespace WHERE n.nspname='p22_stage26' AND c.relkind IN ('r','p','f') AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname,a.attnum");
 result.columns=cols?.map(r=>({relation:id(r.relation),name:id(r.name),typeSchema:id(r.type_schema),type:id(r.type),typmod:r.typmod,notNull:r.not_null,identity:r.identity,generated:r.generated}))??null;
 const missing=wanted.filter(n=>!actual.includes(n)),extra=actual.filter(n=>!wanted.includes(n));
 const legacyUid=cols===null?null:cols.some(r=>r.relation==='installations'&&r.name==='uid');
 result.iam={expected:wanted,actual:tables===null?null:actual.map(id),missing:tables===null?null:missing,extra:tables===null?null:extra.map(id),legacyUid,inventoryMatch:tables!==null&&cols!==null&&!missing.length&&!extra.length&&!legacyUid};
 const constraints=await rows('constraints',"SELECT c.relname AS relation,k.conname AS name,k.contype AS type,k.convalidated AS validated,k.condeferrable AS deferrable,k.condeferred AS deferred,pg_catalog.pg_get_constraintdef(k.oid) AS definition FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class c ON c.oid=k.conrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='p22_stage26' ORDER BY c.relname,k.conname");
 result.constraints=constraints?.map(r=>({relation:id(r.relation),name:id(r.name),type:r.type,validated:r.validated,deferrable:r.deferrable,deferred:r.deferred,definitionDigest:sha(r.definition)}))??null;
 const indexes=await rows('indexes',"SELECT c.relname AS name,i.indisvalid AS valid,i.indisready AS ready,pg_catalog.pg_get_indexdef(c.oid) AS definition FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid=i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='p22_stage26' ORDER BY c.relname");
 result.indexes=indexes?.map(r=>({name:id(r.name),valid:r.valid,ready:r.ready,definitionDigest:sha(r.definition)}))??null;
 const triggers=await rows('triggers',"SELECT c.relname AS relation,t.tgname AS name,pn.nspname AS function_schema,p.proname AS function,t.tgenabled AS enabled,pg_catalog.pg_get_triggerdef(t.oid) AS definition FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace JOIN pg_catalog.pg_proc p ON p.oid=t.tgfoid JOIN pg_catalog.pg_namespace pn ON pn.oid=p.pronamespace WHERE n.nspname='p22_stage26' AND NOT t.tgisinternal ORDER BY c.relname,t.tgname");
 result.triggers=triggers?.map(r=>({relation:id(r.relation),name:id(r.name),functionSchema:id(r.function_schema),function:id(r.function),enabled:r.enabled,definitionDigest:sha(r.definition)}))??null;
 const fk=await rows('foreign_keys',"SELECT n.nspname AS from_schema,c.relname AS from_table,k.conname AS name,rn.nspname AS to_schema,rc.relname AS to_table,k.convalidated AS validated FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class c ON c.oid=k.conrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace JOIN pg_catalog.pg_class rc ON rc.oid=k.confrelid JOIN pg_catalog.pg_namespace rn ON rn.oid=rc.relnamespace WHERE k.contype='f' AND (n.nspname='p22_stage26' OR rn.nspname='p22_stage26') ORDER BY n.nspname,c.relname,k.conname");
 result.foreignKeys=fk?.map(r=>({fromSchema:id(r.from_schema),fromTable:id(r.from_table),name:id(r.name),toSchema:id(r.to_schema),toTable:id(r.to_table),validated:r.validated}))??null;
 const deps=await rows('cross_schema_dependencies',"SELECT a.type AS dependent_type,a.schema AS dependent_schema,a.name AS dependent_name,b.type AS referenced_type,b.schema AS referenced_schema,b.name AS referenced_name,d.deptype AS dependency_type,count(*)::text AS count FROM pg_catalog.pg_depend d CROSS JOIN LATERAL pg_catalog.pg_identify_object(d.classid,d.objid,d.objsubid) a CROSS JOIN LATERAL pg_catalog.pg_identify_object(d.refclassid,d.refobjid,d.refobjsubid) b WHERE (a.schema='p22_stage26' OR b.schema='p22_stage26') AND a.schema IS DISTINCT FROM b.schema GROUP BY a.type,a.schema,a.name,b.type,b.schema,b.name,d.deptype ORDER BY a.schema,a.name,b.schema,b.name");
 result.crossSchemaDependencies=deps?.map(r=>({dependentType:r.dependent_type,dependentSchema:r.dependent_schema===null?null:id(r.dependent_schema),dependentName:r.dependent_name===null?null:id(r.dependent_name),referencedType:r.referenced_type,referencedSchema:r.referenced_schema===null?null:id(r.referenced_schema),referencedName:r.referenced_name===null?null:id(r.referenced_name),type:r.dependency_type,count:count(r.count)}))??null;
 const objects=await rows('namespace_objects',"SELECT a.type,a.name,count(*)::text AS count FROM pg_catalog.pg_depend d CROSS JOIN LATERAL pg_catalog.pg_identify_object(d.classid,d.objid,d.objsubid) a WHERE d.refclassid='pg_catalog.pg_namespace'::regclass AND d.refobjid=pg_catalog.to_regnamespace('p22_stage26') GROUP BY a.type,a.name ORDER BY a.type,a.name");
 result.namespaceObjects=objects?.map(r=>({type:r.type,name:r.name===null?null:id(r.name),count:count(r.count)}))??null;
 result.tables=[];
 if(tables!==null)for(const n of names){
  const rr=await rows('count_'+id(n),'SELECT count(*)::text AS count FROM p22_stage26.'+qid(n));
  const value=rr?.length===1?count(rr[0].count):null;
  if(value===null)errors.push({check:'count_'+id(n),code:'COUNT_UNKNOWN'});
  result.tables.push({name:id(n),rows:value});
 }
 const tableCount=n=>result.tables.find(t=>t.name===n)?.rows??(tables!==null&&!has(n)?'ABSENT':null);
 result.protected={vaultRows:tableCount('drive_oauth_vault'),serviceRows:['receipts','outbox','admin_tracking','iam_security_state','authority','published_media','package_media','catalog_media_revisions'].map(name=>({name,rows:tableCount(name)})),nonEmptyTables:result.tables.filter(t=>t.rows!==null&&t.rows!=='0').map(t=>t.name),dataClassification:'NOT_ATTESTED'};
 const sessions=await rows('sessions',"SELECT coalesce(state,'UNOBSERVABLE') AS state,(xact_start IS NOT NULL) AS in_transaction,count(*)::text AS count FROM pg_catalog.pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend' GROUP BY state,(xact_start IS NOT NULL) ORDER BY state,in_transaction");
 result.sessions=sessions?.map(r=>({state:['active','idle','idle in transaction','idle in transaction (aborted)','fastpath function call','disabled','UNOBSERVABLE'].includes(r.state)?r.state:'OTHER',inTransaction:r.in_transaction,count:count(r.count)}))??null;
 const priv=await rows('privileges',"SELECT has_database_privilege(current_database(),'CREATE') AS database_create,CASE WHEN to_regnamespace('p22_stage26') IS NULL THEN NULL ELSE has_schema_privilege('p22_stage26','USAGE') END AS schema_usage,CASE WHEN to_regnamespace('p22_stage26') IS NULL THEN NULL ELSE has_schema_privilege('p22_stage26','CREATE') END AS schema_create");
 result.privileges=priv?.[0]??null;
 let known=null;
 if(has('receipts'))known=await rows('known_receipts','SELECT key,fingerprint,payload FROM p22_stage26.receipts WHERE key=ANY($1::text[])',[knownKeys]);
 else if(tables!==null)known=[];
 const fp=r=>{try{return typeof r?.fingerprint==='string'&&r.fingerprint===digest(r.payload);}catch{return false;}};
 const entries=key=>known?.filter(r=>r.key===key)??[];
 result.receipts={total:tableCount('receipts'),known:known===null?null:knownKeys.map(key=>{const a=entries(key);return {key,count:a.length,fingerprintsValid:a.length===1?fp(a[0]):null};})};
 if(known!==null&&result.receipts.total!==null&&result.receipts.total!=='ABSENT')result.receipts.otherCount=(BigInt(result.receipts.total)-BigInt(known.length)).toString();
 let native=null,schemaReceipt={status:known===null?'UNKNOWN':'ABSENT'};
 const sr=entries(knownKeys[0]);
 if(sr.length){
  schemaReceipt={status:'FAIL',authorityDigest:hex(sr[0]?.payload?.authorityDigest)};
  try{const p=sr[0].payload,canonical=g.greenfieldReceipt(Object.fromEntries(fields.map(k=>[k,p?.[k]])));
   schemaReceipt.canonical=sr.length===1&&fp(sr[0])&&digest(p)===digest(canonical);
   schemaReceipt.bindingMatch=['database','scope','epoch','targetRef'].every(k=>typeof expected[k]==='string'&&p[k]===expected[k]);
   schemaReceipt.directOrigin=p.installationAuthorizationRef==='direct-p22';
   if(schemaReceipt.canonical&&schemaReceipt.bindingMatch){schemaReceipt.status='PASS';native=canonical;}
  }catch{}
 }
 const fr=entries(knownKeys[1]);let floor={status:known===null?'UNKNOWN':'ABSENT'};
 if(fr.length){floor={status:'FAIL'};try{const p=fr[0].payload,h=p.head;
  checkDirectHead(h,h,'');
  floor.head={sequence:h.sequence,digest:hex(h.digest)};
  floor.bindingMatch=p.database===expected.database&&p.targetRef===expected.targetRef&&h.scope===expected.scope&&h.epoch===expected.epoch;
  if(fr.length===1&&p.version===1&&fp(fr[0])&&floor.bindingMatch)floor.status='PASS';
 }catch{}}
 const ar=entries(knownKeys[2]);let activation={status:known===null?'UNKNOWN':'ABSENT'};
 if(ar.length){const a=await step('activation',()=>g.readFirstActivation(c),{predicate:true});activation=a.ok?{status:'PASS',state:a.value?.state??null}:{status:'FAIL',code:a.code};}
 let ss=null;
 if(has('iam_security_state'))ss=await rows('security_state',"SELECT scope='global' AS global,revision::text AS revision,recovery_status AS status FROM p22_stage26.iam_security_state");
 else if(tables!==null)ss=[];
 result.securityState=ss?.map(r=>({global:r.global===true,revision:count(r.revision),status:['QUARANTINED','READY'].includes(r.status)?r.status:'OTHER'}))??null;
 const global=ss?.filter(r=>r.global===true)??[];
 const tracking=has('admin_tracking')?await rows('admin_tracking',"SELECT count(*)::text AS count,count(*) FILTER (WHERE scope='client:public' AND started_ms>0)::text AS canonical FROM p22_stage26.admin_tracking"):null;
 result.adminTracking=tracking?.[0]??(tables!==null&&!has('admin_tracking')?'ABSENT':null);
 const namespace=await step('namespace',()=>g.emptyGreenfieldNamespace(c),{predicate:true});
 const tg=await step('required_triggers',()=>g.assertGreenfieldTriggers(c),{predicate:true});
 const virgin=await step('virgin_target',()=>g.assertVirginTarget(c,native?{nativeReceipt:native}:{}),{predicate:true});
 result.admit={namespaceEmpty:namespace.ok?namespace.value:null,inventory:status(result.iam.inventoryMatch),requiredTriggers:tg.ok?'PASS':tg.code,schemaReceipt,securityState:global.length===1?{status:global[0].status,revision:count(global[0].revision),singleton:ss.length===1}:ss===null?'UNKNOWN':'ABSENT_OR_CONFLICT',directFloor:floor,firstActivation:activation,virginTarget:virgin.ok?'PASS':virgin.code,
  quarantinedLocalCompatible:!!native&&tg.ok&&result.iam.inventoryMatch&&global.length===1&&global[0].status==='QUARANTINED'&&String(global[0].revision)==='0'&&fr.length===0&&virgin.ok,
  readyLocalCompatible:!!native&&tg.ok&&result.iam.inventoryMatch&&global.length===1&&global[0].status==='READY'&&floor.status==='PASS',
  currentAuthorityComparison:'REQUIRED_SEPARATELY',writerExclusion:'NOT_ATTESTED',mutationAuthorizedByAudit:false};
 result.state=errors.length?'PARTIAL':'COMPLETE';
 return result;
}
function mapRows(rows,keys){if(!Array.isArray(rows))return null;return new Map(rows.map(r=>[keys.map(k=>r[k]).join('.'),hashValue(r)]));}
export function compareReference(actual,reference){
 if(reference?.state!=='PG17_PASS')return {state:['PG17_NOT_RUN','PG17_UNAVAILABLE','PG17_FAIL'].includes(reference?.state)?reference.state:'PG17_NOT_RUN',...(['BOOTSTRAP','LEGACY_MIGRATE','LEGACY_AUDIT','GREENFIELD_MIGRATE','GREENFIELD_AUDIT'].includes(reference?.phase)?{phase:reference.phase}:{}),...(typeof reference?.code==='string'&&/^(?:IAM_[A-Z0-9_]+|SQL_[A-Z0-9_]+|SCHEMA_[A-Z0-9_]+|ERR_ASSERTION|[0-9A-Z]{5}|UNKNOWN)$/.test(reference.code)?{code:reference.code}:{})};
 const diff={};
 for(const [name,keys] of [['relations',['name']],['columns',['relation','name']],['constraints',['relation','name']],['indexes',['name']],['triggers',['relation','name']]]){
  const a=mapRows(actual[name],keys),b=mapRows(reference.schema?.[name],keys);
  diff[name]=!a||!b?null:{missing:[...b.keys()].filter(k=>!a.has(k)),extra:[...a.keys()].filter(k=>!b.has(k)),changed:[...b.keys()].filter(k=>a.has(k)&&a.get(k)!==b.get(k))};
 }
 return {state:'PG17_PASS',serverVersionNum:reference.serverVersionNum,legacyCase:reference.legacyCase,cleanCase:reference.cleanCase,diff};
}
