import test from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../../../scripts/alchemist/deployment-gateway.mjs';
async function gatewayTests(api){
 const assert=(x,m='assertion')=>{if(!x)throw Error(m)},eq=(a,b)=>assert(JSON.stringify(a)===JSON.stringify(b),'not equal');
 const reject=async(fn,code)=>{let e;try{await fn()}catch(x){e=x}assert(e&&(!code||e.message===code),'expected '+code+' got '+e?.message)};
 const clone=x=>JSON.parse(JSON.stringify(x)),u=n=>'00000000-0000-7000-8000-'+String(n).padStart(12,'0'),h=n=>String(n).repeat(64),g=n=>String(n).repeat(40);
 const p={version:1,server:'P22',mode:'FIRST_INSTALL',operationId:u(1),targetRef:'protocol22-staging',scope:'test-scope',epoch:u(2),sourceSha:g(1),runtimeSha:g(2),appSha:g(3),authorityDigest:h(1),identityDigest:h(2),profileDigest:h(3),planDigest:h(4),auto:true,previous:{deploymentId:u(3),releaseId:u(4),generation:'98',commitSha:g(4)},deliveryMode:'GREENFIELD_AUTO',releaseRef:'refs/heads/deploy/task26-hobby-context',database:'test-db',startupOperationId:'startup-test',drainEvidenceRef:'drain-test',deliveryEvidenceRef:'delivery-test',promotionEvidenceRef:'promote-test',cutoverEvidenceRef:'cutover-test',installationAuthorizationRef:'install-test',validUntil:9999999999999,backupDigest:null};
 const snapshot=q=>({...q,authorized:true,credentialsVerified:true,providerBindingVerified:true,previousWriterFenced:true,databaseVerified:true,virginAuthority:true,installedOperationId:null,effectIdle:true,previousLive:true,providerIdle:true});
 const c={kind:'DEPLOY',targetRef:p.targetRef,operationId:p.operationId,binding:'deploy:'+p.sourceSha,principal:'synthetic-owner',floor:{scope:p.scope,epoch:p.epoch,sequence:1,digest:p.authorityDigest,operationId:'genesis-test'}};
 const evidence={state:'COMPLETE',verified:true,deliveryEvidenceRef:p.deliveryEvidenceRef,receiptId:'receipt-test',delivery:{operationId:u(5),deploymentId:u(6),releaseId:u(7),generation:'99',commitSha:p.sourceSha},converged:true,live:true,startup:{operationId:p.startupOperationId,parentOperationId:p.operationId,authorityDigest:p.authorityDigest,outcome:'SETTLED',receiptId:p.startupOperationId}};
 function journal(){let data=null;return {withExclusive:async(_,f)=>f(),read:async()=>clone(data),compareAndSet:async(_,old,next)=>{eq(old,data);data=clone(next);return true},data:()=>data};}
 function fixture({interrupt=null,after=false,once=false,safeFailure=null,nativeWait=false}={}){
  const s=snapshot(p),j=journal(),calls={};let ref=p.previous.commitSha,complete=false,ready=false,admitted=false,settled=false,claim=null,finished=false,now=1;
  const count=async(k,mut)=>{calls[k]=(calls[k]??0)+1;if(interrupt===k&&!after&&(!once||calls[k]===1))throw safeFailure?api.protectedGatewayError(safeFailure):Error('SECRET_DO_NOT_LOG');mut();if(interrupt===k&&after)throw Error('SECRET_DO_NOT_LOG');};
  const configuration={read:async()=>complete?'COMPLETE':'MISSING',write:async()=>count('CONFIGURE',()=>{complete=true})};
  const records={admission:async()=>admitted?'COMPLETE':'MISSING',putAdmission:async()=>count('ADMISSION',()=>{admitted=true}),settlement:async()=>settled?'COMPLETE':'MISSING',putSettlement:async()=>count('SETTLEMENT',()=>{settled=true})};
  const gas={claim:async()=>{await count('CLAIM',()=>{claim=c;s.activeClaim=c;s.effectIdle=false});return c},status:async()=>finished?{state:'SETTLED',claim:c,receipt:{claim:c,outcome:'PASS',receiptId:evidence.receiptId}}:{state:'ACTIVE',claim},finish:async()=>count('FINISH',()=>{finished=true;s.activeClaim=null;s.terminalClaim=c;s.installedOperationId=p.operationId;s.effectIdle=true;ready=true})};
  const git={readRef:async()=>ref,isFastForward:async()=>true,fastForward:async(_,o)=>{eq(o,{expected:p.previous.commitSha,head:p.sourceSha,force:false});await count('PROMOTE',()=>{ref=p.sourceSha;s.previousLive=false;s.providerIdle=false})}};
  let inspections=0,polls=0,firstPollInspections=null;
  const provider={...(nativeWait?{nativeObservation:async stage=>{if(stage!=='DELIVERY')return null;polls++;if(firstPollInspections===null)firstPollInspections=inspections;else eq(inspections,firstPollInspections);return polls<3?'PENDING':'COMPLETE'}}:{}),readDelivery:async()=>ref===p.sourceSha?evidence:{state:'PENDING'},readReady:async()=>ready?{state:'COMPLETE',ready:true,commitSha:p.sourceSha,authorityDigest:p.authorityDigest,activationComplete:true,authorizedChecks:true,physicalDeviceChecks:false}:{state:'PENDING'}};
  const adapter=api.createP22FirstInstallAdapter({custody:{inspect:async()=>{inspections++;return s}},configuration,records,gas,git,provider,clock:()=>now});
  return {s,j,calls,adapter,expire:()=>{now=p.validUntil},changeRef:()=>{ref=g(9)},run:(recoverClaim=false)=>api.runLifecycle({plan:p,adapter,journal:j,readAttempts:nativeWait?3:1,recoverClaim}),polls:()=>polls};
 }
 const tests=[],test=(name,fn)=>tests.push({name,fn});
 test('exact GREENFIELD_AUTO typed records',async()=>{const a=api.greenfieldAdmission(p),b=api.greenfieldSettlement(p,evidence);eq(Object.keys(a).length,20);eq(Object.keys(b).length,10);eq(a.sourceSha,p.runtimeSha);eq(a.commitSha,p.sourceSha);eq(b.delivery,evidence.delivery)});
 test('complete first install and re-entry without duplicate AUTO or mutation',async()=>{const f=fixture();eq((await f.run()).state,'READY');eq((await f.run()).state,'READY');eq(f.calls,{CONFIGURE:1,ADMISSION:1,CLAIM:1,PROMOTE:1,SETTLEMENT:1,FINISH:1});assert(!JSON.stringify(f.j.data()).includes('synthetic-owner'))});
 for(const stage of ['CONFIGURE','ADMISSION','CLAIM','PROMOTE','SETTLEMENT','FINISH']){
  test('lost acknowledgement after '+stage,async()=>{const f=fixture({interrupt:stage,after:true});eq((await f.run()).state,'READY');eq(f.calls[stage],1)});
  test('unknown effect before '+stage+' never replayed',async()=>{const f=fixture({interrupt:stage});await reject(f.run,'GATEWAY_'+stage+'_UNSETTLED');await reject(f.run,'GATEWAY_'+stage+'_UNSETTLED');eq(f.calls[stage],1);assert(!JSON.stringify(f.j.data()).includes('SECRET'))});
 }
 test('explicit same-plan recovery of missing FIRST_INSTALL CLAIM, once and no journal reset',async()=>{
  const f=fixture({interrupt:'CLAIM',once:true});
  await reject(f.run,'GATEWAY_CLAIM_UNSETTLED');eq(f.j.data().stages.CLAIM,'ATTEMPTED');
  await reject(f.run,'GATEWAY_CLAIM_UNSETTLED');eq(f.calls.CLAIM,1);
  eq((await f.run(true)).state,'READY');eq(f.calls,{CONFIGURE:1,ADMISSION:1,CLAIM:2,PROMOTE:1,SETTLEMENT:1,FINISH:1});
  eq((await f.run(true)).state,'READY');eq(f.calls.CLAIM,2);
 });
 test('controlled recovery still fails closed on changed previous/provider state or expired admission',async()=>{
  for(const key of ['previousLive','providerIdle']){
   const f=fixture({interrupt:'CLAIM',once:true});await reject(f.run,'GATEWAY_CLAIM_UNSETTLED');f.s[key]=false;
   await reject(()=>f.run(true),'GATEWAY_CLAIM_PRECONDITION');eq(f.calls.CLAIM,1);eq(f.j.data().stages.CLAIM,'ATTEMPTED');
  }
  const f=fixture({interrupt:'CLAIM',once:true});await reject(f.run,'GATEWAY_CLAIM_UNSETTLED');f.changeRef();await reject(()=>f.run(true),'GATEWAY_CLAIM_PRECONDITION');eq(f.calls.CLAIM,1);
  const x=fixture({interrupt:'CLAIM',once:true});await reject(x.run,'GATEWAY_CLAIM_UNSETTLED');x.expire();await reject(()=>x.run(true),'GATEWAY_CLAIM_ADMISSION_EXPIRED');eq(x.calls.CLAIM,1);
 });
 test('failed controlled CLAIM returns safe cause, no PROMOTE and no loop',async()=>{
  const f=fixture({interrupt:'CLAIM',safeFailure:'COMMON_EFFECT_BUSY'});
  await reject(f.run,'COMMON_EFFECT_BUSY');await reject(()=>f.run(true),'COMMON_EFFECT_BUSY');
  eq(f.calls.CLAIM,2);assert(!f.calls.PROMOTE);eq(f.j.data().stages.CLAIM,'ATTEMPTED');await reject(f.run,'GATEWAY_CLAIM_UNSETTLED');eq(f.calls.CLAIM,2);
 });
 test('explicit recovery never retries other attempted effects',async()=>{
  for(const stage of ['CONFIGURE','ADMISSION','SETTLEMENT','FINISH']){
   const f=fixture({interrupt:stage,once:true});await reject(f.run,'GATEWAY_'+stage+'_UNSETTLED');await reject(()=>f.run(true),['CONFIGURE','ADMISSION'].includes(stage)?'GATEWAY_CLAIM_RECOVERY_STATE_CONFLICT':'GATEWAY_'+stage+'_UNSETTLED');eq(f.calls[stage],1);
  }
  const f=fixture();await reject(()=>f.run(true),'GATEWAY_CLAIM_RECOVERY_STATE_CONFLICT');eq(f.calls,{});
 });
 test('explicit same-plan recovery of missing PROMOTE, without repeating CLAIM or resetting journal',async()=>{
  const f=fixture({interrupt:'PROMOTE',once:true});await reject(f.run,'GATEWAY_PROMOTE_UNSETTLED');eq(f.j.data().stages.PROMOTE,'ATTEMPTED');eq(f.j.data().stages.CLAIM,'COMPLETE');await reject(f.run,'GATEWAY_PROMOTE_UNSETTLED');eq(f.calls.PROMOTE,1);eq((await f.run(true)).state,'READY');eq(f.calls,{CONFIGURE:1,ADMISSION:1,CLAIM:1,PROMOTE:2,SETTLEMENT:1,FINISH:1});eq((await f.run(true)).state,'READY');eq(f.calls.PROMOTE,2);
  for(const k of ['previousLive','providerIdle','ref']){const x=fixture({interrupt:'PROMOTE',once:true});await reject(x.run,'GATEWAY_PROMOTE_UNSETTLED');if(k==='ref')x.changeRef();else x.s[k]=false;await reject(()=>x.run(true),'GATEWAY_SERVING_REF_CONFLICT');eq(x.calls.PROMOTE,1);}
  const y=fixture({interrupt:'PROMOTE',safeFailure:'GATEWAY_HTTP_RESPONSE_INVALID'});await reject(y.run,'GATEWAY_HTTP_RESPONSE_INVALID');await reject(()=>y.run(true),'GATEWAY_HTTP_RESPONSE_INVALID');eq(y.calls.PROMOTE,2);eq(y.calls.CLAIM,1);
 });
 test('native wait performs no GAS7 qualification between pending observations',async()=>{const f=fixture({nativeWait:true});eq((await f.run()).state,'READY');eq(f.polls(),3);eq(f.calls,{CONFIGURE:1,ADMISSION:1,CLAIM:1,PROMOTE:1,SETTLEMENT:1,FINISH:1});});
 test('broker preserves safe server error without raw response',async()=>{
  for(const [code,want] of [['COMMON_EFFECT_BUSY','COMMON_EFFECT_BUSY'],['GAS7_OPERATION_UNAVAILABLE','GAS7_OPERATION_UNAVAILABLE'],['SECRET_DO_NOT_LOG','GATEWAY_GAS7_OPERATION_NOT_CONFIRMED']]){
   const b=api.createGas7Broker({endpoint:'https://script.google.com/macros/s/test/exec',ownerToken:async()=> 'fixture-token',request:async()=>({status:200,headers:{get:()=> 'application/json'},json:async()=>({ok:false,status:409,error:{code}})})});
   await reject(()=>b.claim(p),want);
  }
 });
 for(const [k,v] of [['targetRef','other'],['sourceSha',g(9)],['authorityDigest',h(9)],['profileDigest',h(9)],['identityDigest',h(9)],['planDigest',h(9)],['credentialsVerified',false],['auto',false],['databaseVerified',false],['providerBindingVerified',false],['previousWriterFenced',false]])test('wrong protected '+k+' fails before mutation',async()=>{const f=fixture();f.s[k]=v;await reject(f.run);eq(f.calls,{})});
 test('missing material or wrong startup evidence',async()=>{await reject(()=>api.resolveP22Environment(p,{}),'GATEWAY_P22_MATERIAL_REQUIRED');await reject(()=>api.greenfieldSettlement(p,{...evidence,startup:{...evidence.startup,outcome:'DENIED'}}),'GATEWAY_DELIVERY_EVIDENCE_REQUIRED')});
 test('missing-only config retains existing value, no independent AUTO',async()=>{
  const profile={version:1,database:p.database,scope:p.scope,epoch:p.epoch,audience:'test',endpoint:'https://script.google.com/macros/s/test/exec',targetRef:p.targetRef,readerSubject:'reader',machineSubject:'machine',machineAudience:'test',buildPolicy:{},ratePolicies:{},javaPath:'/app/vendor/iam-attestation/jre/bin/java',classpath:'/app/vendor/iam-attestation/lib/*'};
  const mat={verified:true,planDigest:p.planDigest,database:p.database,profileDigest:p.profileDigest,profile,databaseUrl:'postgresql://synthetic:secret@test.invalid/db'};
  let actual=Object.fromEntries(api.envKeys.map(k=>[k,null]));actual.P22_GREENFIELD_COMMIT_SHA=p.sourceSha;let writes=0,unsafe=true;
  const config=api.createMissingConfiguration({resolveMaterial:async()=>mat,readEnvironment:async()=>actual,assertNoIndependentAuto:async()=>!unsafe,writeMissingAtomically:async(_,values,keys)=>{writes++;assert(!keys.includes('P22_GREENFIELD_COMMIT_SHA'));Object.assign(actual,values)}});
  await reject(()=>config.write(p),'GATEWAY_ENV_AUTO_UNSAFE');unsafe=false;await config.write(p);eq(await config.read(p),'COMPLETE');await config.write(p);eq(writes,1);actual.P22_STAGE26_DATABASE_URL='different';await reject(()=>config.read(p),'GATEWAY_ENV_CONFLICT');eq(writes,1);
 });
 test('typed record writer only two fixed slots, exact retention, rejects conflict',async()=>{
  const props=new Map(),s=snapshot(p),store={get:k=>props.get(k)??null,set:(k,v)=>props.set(k,v)},r=api.createGreenfieldRecords({withAuthorizedCurrent:async(_,fn)=>fn(s),store,clock:()=>1});
  eq(await r.admission(p),'MISSING');await r.putAdmission(p);await r.putAdmission(p);eq(await r.admission(p),'COMPLETE');s.activeClaim=c;s.deliveryVerified=true;s.deliveryEvidence=evidence;await r.putSettlement(p,evidence);eq(await r.settlement(p,evidence),'COMPLETE');eq([...props.keys()],['gas7.mvp.deployAdmission.v1','gas7.mvp.deploySettlement.v1']);await reject(()=>r.putSettlement(p,{...evidence,receiptId:'different'}),'GATEWAY_SETTLEMENT_NOT_QUALIFIED');
 });
 test('Git adapter exact non-force FF and readback',async()=>{
  let ref=p.previous.commitSha,n=0;const a=api.createGitHubServingAdapter({request:async(method,url,body)=>{if(method==='PATCH'){eq(body,{sha:p.sourceSha,force:false});n++;ref=body.sha;return {}}if(url.includes('/compare/'))return {status:'ahead',behind_by:0,ahead_by:2,merge_base_commit:{sha:p.previous.commitSha}};return {ref:p.releaseRef,object:{sha:ref}}}});
  await a.fastForward(p,{expected:p.previous.commitSha,head:p.sourceSha,force:false});eq(await a.readRef(p),p.sourceSha);await reject(()=>a.fastForward(p,{expected:p.previous.commitSha,head:p.sourceSha,force:false}),'GATEWAY_PROMOTION_DENIED');eq(n,1);
 });
 test('existing UPDATE retains identity and requires archive/drain',async()=>{
  const q={...p,mode:'UPDATE',deliveryMode:'ONREZA_AUTO',releaseRef:'refs/heads/release/protocol22',backupDigest:h(5),rollbackEvidenceRef:'rollback'};api.validatePlan(q);await reject(()=>api.validatePlan({...q,backupDigest:null}),'GATEWAY_BACKUP_REQUIRED');
  let done=false,n=0;const j=journal(),a=api.createExistingLifecycleAdapter({qualify:async()=>snapshot(q),readExisting:async()=>done?'COMPLETE':'MISSING',invokeExisting:async()=>{n++;done=true}});
  await api.runLifecycle({plan:q,adapter:a,journal:j});await api.runLifecycle({plan:q,adapter:a,journal:j});eq(n,1);
 });
 for(const mode of ['REDEPLOY','RECOVERY'])test(mode+' requires existing explicit recovery authorization and backup',async()=>{
  const q={...p,mode,deliveryMode:'EXISTING_AUTHORIZED_RECOVERY',releaseRef:'refs/heads/release/protocol22',backupDigest:h(5),rollbackEvidenceRef:'rollback',recoveryEvidenceRef:'recover',recoveryAuthorized:true};api.validatePlan(q);await reject(()=>api.validatePlan({...q,recoveryAuthorized:false}));
 });
 test('GAS7 immutable RESUME/ACTIVATE_EXISTING contract, AUTO off',async()=>{const q={...p,server:'GAS7',mode:'REDEPLOY',auto:false,backupDigest:h(5),rollbackEvidenceRef:'rollback',installerSha:g(5),installerMode:'RESUME',candidateHash:h(6),provisioningDigest:h(7)};api.validatePlan(q);await reject(()=>api.validatePlan({...q,installerMode:'INSTALL'}),'GATEWAY_IMMUTABLE_VERSION_REQUIRED');await reject(()=>api.validatePlan({...q,auto:true}),'GATEWAY_AUTO_POLICY')});
 test('checkpoint CAS failure prevents effect',async()=>{const f=fixture();f.j.compareAndSet=async()=>false;await reject(f.run,'GATEWAY_CHECKPOINT_WRITE_UNKNOWN');eq(f.calls,{})});
 test('external protected read exception is redacted',async()=>{const f=fixture();f.j.read=async()=>{throw Error('postgresql://test:SECRET_DO_NOT_LOG@host/db')};await reject(f.run,'GATEWAY_EXTERNAL_STATE_UNKNOWN');eq(f.calls,{})});
 test('external qualification error is redacted before any write',async()=>{const f=fixture();const adapter={...f.adapter,qualify:async()=>{throw Error('SECRET_DO_NOT_LOG')}};await reject(()=>api.runLifecycle({plan:p,adapter,journal:f.j}),'GATEWAY_EXTERNAL_STATE_UNKNOWN');eq(f.calls,{})});
 test('missing protected ports denied before journal or external mutation',async()=>{await reject(()=>api.createP22FirstInstallAdapter({}),'GATEWAY_PROTECTED_PORT_REQUIRED');await reject(()=>api.createMissingConfiguration({}),'GATEWAY_PROTECTED_PORT_REQUIRED');await reject(()=>api.createGreenfieldRecords({}),'GATEWAY_PROTECTED_PORT_REQUIRED');await reject(()=>api.createGitHubServingAdapter({}),'GATEWAY_PROTECTED_PORT_REQUIRED');await reject(()=>api.createExistingLifecycleAdapter({}),'GATEWAY_PROTECTED_PORT_REQUIRED');});
 test('entry point fails closed with no protected custody',async()=>{await reject(()=>api.runP22FirstInstall({plan:p,environment:{}}),'GATEWAY_PROTECTED_PORT_REQUIRED')});
 const result=[];for(const t of tests){try{await t.fn();result.push({name:t.name,pass:true})}catch(e){result.push({name:t.name,pass:false,error:e.message})}}return result;
}
test('DEPLOY-GATEWAY-01 actual source fixtures',async t=>{for(const r of await gatewayTests(api))await t.test(r.name,()=>assert.ok(r.pass,r.error));});
