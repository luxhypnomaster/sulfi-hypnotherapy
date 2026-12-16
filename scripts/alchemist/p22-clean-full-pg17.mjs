// Test-only populated legacy transition, fixed loopback DB names and synthetic data.
// Not an installer; no provider credentials, external network requests or deploy effects.
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {mkdirSync,writeFileSync} from 'node:fs';
const port=Number(process.env.P22_FIXTURE_PORT),temp=process.env.RUNNER_TEMP;
assert(Number.isInteger(port)&&port>0&&port<=65535&&temp);
const source=join(process.cwd(),'p22source');
const {Pool}=createRequire(join(source,'package.json'))('pg');
const load=p=>import(pathToFileURL(join(source,p)).href);
const {PostgresRepository}=await load('onreza26/adapters/postgres.mjs');
const {probeSchema,verifySchemaTarget,schemaInventorySql}=await load('onreza26/core/schema_profile.mjs');
const {greenfieldBaseProfile,readGreenfieldIamSql,greenfieldReceipt,saveGreenfieldReceipt,assertVirginTarget,assertGreenfieldTriggers,assertVirginAuthority}=await load('onreza26/research/iam/greenfield_target.mjs');
const {assertR1Inventory}=await load('onreza26/research/iam/p22_iam_candidate.mjs');
const {createDirectP22Runtime}=await load('onreza26/research/iam/direct_p22_runtime.mjs');
const {createGas7AuthorityReader}=await load('onreza26/research/iam/gas7_authority_reader.mjs');
const {createGas7R1Bindings}=await load('onreza26/research/iam/gas7_r1_bindings.mjs');
const {driveOAuthVault}=await load('onreza26/adapters/drive_oauth_vault.mjs');
const {digest}=await load('onreza26/core/contracts.mjs');
const loadNext=p=>import(pathToFileURL(join(process.cwd(),'p22next',p)).href);
const {createDirectP22Runtime:createV2}=await loadNext('onreza26/research/iam/direct_p22_runtime.mjs');
const {advanceDirectSchema}=await loadNext('onreza26/research/iam/direct_schema_updates.mjs');
const {assertBoundSession:boundV1}=await load('onreza26/research/iam/bound_session.mjs');
const {assertBoundSession:boundV2}=await loadNext('onreza26/research/iam/bound_session.mjs');
const database='p22_fixture_transition',referenceDb='p22_fixture_reference';
const profile={driveVault:true,packageAdmission:true,packageMedia:true,capsulesV2:true,adminV1:true};
const scope='fixture_scope',epoch='fixture_epoch',targetRef='fixture_target',ownerSubject='fixture-owner';
const documentId='1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4';
const authority={schemaVersion:1,securityRevision:'0',accounts:[{uid:'fixture-owner-uid',issuer:'https://accounts.google.com',subject:ownerSubject,role:'OWNER',roleVersion:1,canManageSubordinateRoles:false,blocked:false,userGeneration:'1'}],installations:[],links:[]};
const record={version:1,state:'ACTIVE',scope,epoch,sequence:1,previous:'0'.repeat(64),operationId:'fixture-genesis',authority};
const raw=JSON.stringify(record)+'\n';
const cfg={documentId,scope,epoch,targetRef,readAccessToken:async()=> 'fixture-read-only'};
const originalFetch=globalThis.fetch;
let docsAvailable=true,docReads=0;
globalThis.fetch=async (url,options)=>{
 assert.equal(String(url),'https://docs.googleapis.com/v1/documents/'+documentId);
 assert.equal(options.method,'GET');assert.equal(options.headers.Authorization,'Bearer fixture-read-only');
 docReads++;
 if(!docsAvailable)return new Response('{}',{status:503});
 return new Response(JSON.stringify({documentId,body:{content:[{startIndex:1,endIndex:1+raw.length,paragraph:{elements:[{textRun:{content:raw}}]}}]}}),{status:200});
};
const pools=[];
function makePool(db){
 assert([database,referenceDb].includes(db));
 const p=new Pool({host:'127.0.0.1',port,user:'postgres',password:'p22_fixture_only',database:db,ssl:false,max:2,connectionTimeoutMillis:5000});
 pools.push(p);return p;
}
const clientId='48133443133-fixture.apps.googleusercontent.com',folderId='fixture-folder',vaultKey=Buffer.alloc(32,3);
const env={P22_ENVIRONMENT:'staging',P22_BACKUP:'disabled',P22_GOOGLE_OWNER_SUBJECTS:JSON.stringify([ownerSubject]),P22_GOOGLE_WEB_AUDIENCE:'fixture-web.apps.googleusercontent.com',P22_DRIVE_CLIENT_ID:clientId,P22_DRIVE_PROBE_FOLDER_ID:folderId,P22_DRIVE_CLIENT_SECRET:'fixture-only',P22_DRIVE_VAULT_KEY:vaultKey.toString('base64')};
const runtime={audience:'fixture-audience',sessionKey:Buffer.alloc(32,1),rateKey:Buffer.alloc(32,2),buildPolicy:{revision:1,builds:[{product:'MASTER',packageName:'com.fixture.master',signerSha256:'a'.repeat(64),minVersionCode:'31'},{product:'CLIENT',packageName:'com.fixture.client',signerSha256:'b'.repeat(64),minVersionCode:'31'}]},ratePolicies:Object.fromEntries(['ENROLL_ISSUE','ENROLL_COMPLETE','RESUME_ISSUE','RESUME_COMPLETE','STEPUP_ISSUE','STEPUP_COMPLETE'].map(k=>[k,{perPeer:10,global:100,windowSec:60}])),javaPath:join(source,'onreza26/vendor/iam-attestation/jre/bin/java'),classpath:join(source,'onreza26/vendor/iam-attestation/lib/*'),peerFromRequest:()=> 'fixture-peer'};

const result={mode:'FIXTURE_ONLY',state:'FAIL',sourceV2:'89be80b0b5f49080d9c29880ba19eafd6434a719',checks:{}};
const pass=name=>{result.checks[name]='PASS';console.log('PASS',name);};
const catalog=async p=>(await p.query(schemaInventorySql)).rows.map(x=>JSON.stringify(x)).sort();
const oidSql="SELECT relname,oid::text AS oid FROM pg_class WHERE relnamespace=to_regnamespace('p22_stage26') AND relkind='r' ORDER BY relname";
const snapshot=async p=>{
 const tables=(await p.query("SELECT tablename FROM pg_tables WHERE schemaname='p22_stage26' AND tablename<>'schema_migrations' ORDER BY tablename")).rows;
 const out={};
 for(const {tablename:t} of tables){assert(/^[a-z0-9_]+$/.test(t));out[t]=digest((await p.query('SELECT to_jsonb(x) AS row FROM p22_stage26.'+t+' x ORDER BY to_jsonb(x)::text')).rows);}
 return out;
};
let phase='BOOTSTRAP';
try{
 const pool=makePool(database),refPool=makePool(referenceDb);
 const repo=new PostgresRepository(pool,{expectedDatabase:database});
 const v=(await pool.query("SELECT current_setting('server_version_num') AS n")).rows[0].n;
 assert.equal(Math.floor(Number(v)/10000),17);result.postgres=v;
 const make=(factory,p,db)=>factory(env,{pool:p,expectedDatabase:db,authorityConfig:cfg,runtime});
 phase='V1_NATIVE';const a=make(createDirectP22Runtime,pool,database);await a.admit();assert.equal(await a.readiness(),true);
 const vault=driveOAuthVault({pool,key:vaultKey,clientId,folderId});
 await vault.save({ownerPermissionId:'fixture-owner-permission',refreshToken:'fixture-private-grant'});
 await pool.query("INSERT INTO p22_stage26.identities VALUES ('fixture-user','https://accounts.google.com','fixture-client')");
 await pool.query("INSERT INTO p22_stage26.authority(uid,role) VALUES ('fixture-user','CLIENT')");
 await pool.query("INSERT INTO p22_stage26.iam_user_security(uid) VALUES ('fixture-user')");
 const key=generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey.export({format:'der',type:'spki'});
 const fp=createHash('sha256').update(key).digest('hex');
 const claim={sid:'fixture-session',sub:'fixture-user',iid:'fixture-device',rv:1};
 await pool.query("INSERT INTO p22_stage26.installations(iid) VALUES ('fixture-device')");
 await pool.query("INSERT INTO p22_stage26.installation_security(iid,blocked,generation) VALUES ('fixture-device',false,1)");
 await pool.query("INSERT INTO p22_stage26.iam_installation_identity(iid,product,device_mode,key_id,public_key_spki,key_fingerprint,verification_method,verification_policy_revision,package_name,signer_sha256,verified_at) VALUES ('fixture-device','CLIENT','PERSONAL','fixture-key',$1,$2,'ANDROID_KEY_ATTESTATION_V1',1,'com.fixture.client',$3,CURRENT_TIMESTAMP)",[key,fp,'b'.repeat(64)]);
 await pool.query("INSERT INTO p22_stage26.iam_trust_links(uid,iid,product,device_mode,status,confirmed_at) VALUES ('fixture-user','fixture-device','CLIENT','PERSONAL','ACTIVE',CURRENT_TIMESTAMP)");
 await pool.query("INSERT INTO p22_stage26.iam_session_families(family_id,uid,iid,trust_revision,installation_generation,user_generation,key_version,resume_digest) VALUES ('fixture-family','fixture-user','fixture-device',1,1,1,1,$1)",['c'.repeat(64)]);
 await pool.query("INSERT INTO p22_stage26.sessions(sid,uid,iid,request_id,expires_at,role_version,scopes,installation_generation) VALUES ('fixture-session','fixture-user','fixture-device','fixture-request',9999999999,1,'[\"client:public\"]',1)");
 await pool.query("INSERT INTO p22_stage26.iam_access_bindings(sid,family_id,uid,iid) VALUES ('fixture-session','fixture-family','fixture-user','fixture-device')");
 assert.deepEqual(await repo.transaction(c=>boundV1(c,claim,1000)),{product:'CLIENT'});

 const before=await snapshot(pool),baseOids=(await pool.query(oidSql)).rows,baseCatalog=await catalog(pool);
 assert.equal(Object.keys(before).length,51);
 const receipt=(await pool.query("SELECT payload FROM p22_stage26.receipts WHERE key='iam:greenfield-schema:v1'")).rows[0].payload;
 pass('NATIVE_V1_WITH_USER_AND_VAULT');
 phase='RETAIN';await pool.query('ALTER SCHEMA p22_stage26 RENAME TO p22_fixture_retained');
 const retained=(await pool.query('SELECT to_jsonb(v) AS payload FROM p22_fixture_retained.drive_oauth_vault v')).rows;
 assert.equal(retained.length,1);
 phase='CLEAN_V2';const clean=make(createV2,pool,database);await clean.admit();assert.equal(await clean.readiness(),true);
 await pool.query('INSERT INTO p22_stage26.drive_oauth_vault SELECT * FROM p22_fixture_retained.drive_oauth_vault');
 assert.deepEqual((await pool.query('SELECT to_jsonb(v) AS payload FROM p22_stage26.drive_oauth_vault v')).rows,retained);
 assert.deepEqual(await vault.load(),{ownerPermissionId:'fixture-owner-permission',refreshToken:'fixture-private-grant'});
 assert.equal(await clean.readiness(),true);
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM p22_stage26.identities WHERE uid='fixture-user'")).rows[0].n,0);
 pass('CLEAN_V2_VAULT_READY');
 phase='REFERENCE';const reference=make(createV2,refPool,referenceDb);await reference.admit();assert.deepEqual(await catalog(refPool),await catalog(pool));
 pass('CLEAN_CATALOG_EQUAL');
 phase='REVERSE';await pool.query('BEGIN'); // use a dedicated client below instead of pool transaction
 await pool.query('ROLLBACK');
 await repo.transaction(async c=>{
 await c.query('ALTER SCHEMA p22_stage26 RENAME TO p22_fixture_new');
 await c.query('ALTER SCHEMA p22_fixture_retained RENAME TO p22_stage26');
 });
 assert.deepEqual(await snapshot(pool),before);assert.deepEqual(await catalog(pool),baseCatalog);
 assert.deepEqual((await pool.query(oidSql)).rows,baseOids);
 const restored=make(createDirectP22Runtime,pool,database);await restored.admit();assert.equal(await restored.readiness(),true);
 assert.deepEqual(await repo.transaction(c=>boundV1(c,claim,1000)),{product:'CLIENT'});
 pass('REVERSIBLE_SCHEMA_RETAINED');
 result.state='PASS';console.log('PG17_CLEAN_REHEARSAL_PASS');
}catch(e){
 result.phase=phase;result.code=typeof e?.code==='string'&&/^[A-Z0-9_]{1,80}$/.test(e.code)?e.code:typeof e?.message==='string'&&/^[A-Z0-9_]{1,80}$/.test(e.message)?e.message:'FIXTURE_ASSERTION_OR_ERROR';
 console.error('PG17_SCHEMA_UPDATE_FAIL',result.phase,result.code);process.exitCode=1;
}finally{
 globalThis.fetch=originalFetch;
 await Promise.all(pools.map(p=>p.end()));
 const dir=join(temp,'p22-transition');mkdirSync(dir,{recursive:true});writeFileSync(join(dir,'RESULT.json'),JSON.stringify(result,null,2));
}
