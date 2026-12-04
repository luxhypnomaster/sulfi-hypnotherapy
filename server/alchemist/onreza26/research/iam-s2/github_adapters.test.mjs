import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,verify} from 'node:crypto';
import {createAppTokenIssuer,createGasAppSigner} from './github_app.mjs';
import {createOidcKeys,createOidcVerifier,callbackAudience} from './github_oidc.mjs';
const kp=generateKeyPairSync('rsa',{modulusLength:2048,publicExponent:65537});
const next=generateKeyPairSync('rsa',{modulusLength:2048,publicExponent:65537});
const enc=s=>Buffer.from(s).toString('base64url');
const sig=(s,k=kp.privateKey)=>sign('RSA-SHA256',Buffer.from(s),k).toString('base64url');
const now=2000000000;
function appFixture(mode='DIAGNOSTIC_READ'){
 let time=now,revision='r1',calls=0,grant=true;
 let response={token:'synthetic-fixture-token-not-real',expires_at:new Date((now+3600)*1000).toISOString(),permissions:{actions:mode==='DIAGNOSTIC_READ'?'read':'write',metadata:'read'},repositories:[{id:1234}]};
 const options={clientId:'synthetic-app',installationId:'4321',repositoryId:'1234',mode,encodeUtf8:enc,signRs256:s=>sig(s),clock:()=>time,
  checkCurrentGrant:async()=>grant?{status:'CURRENT',mode,clientId:'synthetic-app',installationId:'4321',repositoryId:'1234',revisionRef:revision,expiresAt:time+3600}:null,
  transport:async req=>{calls++;assert.equal(req.url,'https://api.github.com/app/installations/4321/access_tokens');assert.equal(req.redirect,'error');assert.equal(req.method,'POST');
   assert.deepEqual(JSON.parse(req.body),{repository_ids:[1234],permissions:{actions:mode==='DIAGNOSTIC_READ'?'read':'write'}});
   const [h,p,s]=req.headers.Authorization.slice(7).split('.');assert.ok(verify('RSA-SHA256',Buffer.from(h+'.'+p),kp.publicKey,Buffer.from(s,'base64url')));
   assert.deepEqual(JSON.parse(Buffer.from(h,'base64url')), {alg:'RS256',typ:'JWT'});
   assert.deepEqual(JSON.parse(Buffer.from(p,'base64url')), {iat:time-60,exp:time+240,iss:'synthetic-app'});
   return {status:201,body:JSON.stringify(response)};}};
 return {options,response,calls:()=>calls,changeRevision:()=>revision='r2',revoke:()=>grant=false,advance:n=>time+=n};
}
test('GitHub App JWT, exact repo/permission, demand-driven single flight and current grant',async()=>{
 const f=appFixture(),app=createAppTokenIssuer(f.options);
 assert.equal(f.calls(),0);
 const [a,b]=await Promise.all([app.getToken(),app.getToken()]);
 assert.equal(a.token,b.token);assert.equal(f.calls(),1);
 await app.getToken();assert.equal(f.calls(),1);
 f.changeRevision();await app.getToken();assert.equal(f.calls(),2);
 f.revoke();await assert.rejects(app.getToken(),{code:'S2_APP_GRANT'});assert.equal(f.calls(),2);
});
test('separate synthetic dispatch grant requests only actions write, not broad repository rights',async()=>{
 const f=appFixture('SYNTHETIC_DISPATCH');await createAppTokenIssuer(f.options).getToken();assert.equal(f.calls(),1);
 assert.throws(()=>createAppTokenIssuer({...f.options,mode:'PRODUCTION'}),{code:'S2_APP_CONFIG'});
});
test('GitHub App rejects expanded or missing repository/permissions and invalid expiry',async()=>{
 for(const edit of [x=>x.repositories.push({id:9}),x=>delete x.repositories,x=>x.permissions.contents='write',x=>x.permissions.actions='write',x=>x.expires_at=new Date((now+10000)*1000).toISOString()]){
  const f=appFixture();edit(f.response);await assert.rejects(createAppTokenIssuer(f.options).getToken());
 }
});
test('GitHub App does not leak transport errors or retry unknown mint',async()=>{
 const f=appFixture();let calls=0;f.options.transport=async()=>{calls++;throw Error('sensitive fixture');};
 await assert.rejects(createAppTokenIssuer(f.options).getToken(),{code:'S2_APP_UNAVAILABLE'});assert.equal(calls,1);
});
test('GAS Utilities JWT adapter interoperates with Node crypto emulation',async()=>{
 const f=appFixture();const util={Charset:{UTF_8:'UTF-8'},base64EncodeWebSafe:x=>Buffer.from(x).toString('base64url'),computeRsaSha256Signature:(s,k)=>Array.from(sign('RSA-SHA256',Buffer.from(s),k))};
 const a=createGasAppSigner(util,kp.privateKey.export({format:'pem',type:'pkcs8'}));
 await createAppTokenIssuer({...f.options,...a}).getToken();assert.equal(f.calls(),1);
});
function oidcFixture(){
 let time=now,keys=[{...kp.publicKey.export({format:'jwk'}),kid:'k1',alg:'RS256',use:'sig'}],calls=0,jobCalls=0,jobEdit={};
 const b={environment:'synthetic-i1',purpose:'SYNTHETIC_I1',messageType:'TEST_ACK',requestId:'request-1',operationId:'op-1',testId:'test-1',challenge:'a'.repeat(64),envelopeDigest:'b'.repeat(64),payloadDigest:'c'.repeat(64),runId:'123',runAttempt:'1',jobId:'456',repository:'example/test',subject:'repo:example/test:ref:refs/heads/test/s2',
  executor:{repositoryId:'1234',jobRef:'controlled',workflowRef:'.github/workflows/test.yml',workflowSha:'d'.repeat(40),sourceSha:'e'.repeat(40),ref:'refs/heads/test/s2'}};
 const claims={iss:'https://token.actions.githubusercontent.com',aud:callbackAudience(b),sub:b.subject,repository_id:b.executor.repositoryId,repository:b.repository,ref:b.executor.ref,sha:b.executor.sourceSha,workflow_sha:b.executor.workflowSha,workflow_ref:b.repository+'/'+b.executor.workflowRef+'@'+b.executor.ref,run_id:b.runId,run_attempt:b.runAttempt,event_name:'workflow_dispatch',iat:now-10,nbf:now-10,exp:now+290,jti:'jti-1'};
 const keyPort=createOidcKeys({clock:()=>time,transport:async req=>{calls++;assert.equal(req.url,'https://token.actions.githubusercontent.com/.well-known/jwks');assert.equal(req.redirect,'error');return {status:200,body:JSON.stringify({keys}),cacheControl:'max-age=300',age:0};}});
 const adapter=createOidcVerifier({keys:keyPort,clock:()=>time,resolveCurrentJob:async req=>{jobCalls++;return {...req,status:'VERIFIED_CURRENT',observedAt:time,isolatedWorkflowVerified:true,exclusiveOidcJob:true,workflowJobCount:1,...jobEdit};}});
 const token=(edit={},header={},key=kp.privateKey)=>{const s=enc(JSON.stringify({alg:'RS256',kid:'k1',typ:'JWT',...header}))+'.'+enc(JSON.stringify({...claims,...edit}));return s+'.'+sig(s,key);};
 return {b,claims,token,adapter,keyPort,calls:()=>calls,jobCalls:()=>jobCalls,setKeys:k=>keys=k,setJob:e=>jobEdit=e,advance:n=>time+=n};
}
test('OIDC signature, exact GitHub claims and current job proof; no execution permission',async()=>{
 const f=oidcFixture();const x=await f.adapter.verify(f.token(),f.b);assert.equal(x.status,'IDENTITY_VERIFIED_NOT_ADMITTED');assert.equal(x.jobId,'456');assert.equal(f.calls(),1);await f.adapter.verify(f.token(),f.b);assert.equal(f.calls(),1);
});
test('OIDC rejects wrong identity, workflow/ref/run, purpose and callback body binding',async()=>{
 const f=oidcFixture();
 for(const edit of [{iss:'https://evil.example'},{aud:'other'},{sub:'other'},{repository_id:'9'},{repository:'other/test'},{sha:'f'.repeat(40)},{workflow_sha:'f'.repeat(40)},{workflow_ref:'other'},{ref:'refs/heads/main'},{run_id:'2'},{run_attempt:'2'},{event_name:'pull_request'},{job_workflow_ref:'reusable'}])await assert.rejects(f.adapter.verify(f.token(edit),f.b),{code:'S2_OIDC_CLAIMS'});
 for(const edit of [{payloadDigest:'f'.repeat(64)},{envelopeDigest:'f'.repeat(64)},{challenge:'f'.repeat(64)},{jobId:'999'}])await assert.rejects(f.adapter.verify(f.token(),{...f.b,...edit}),{code:'S2_OIDC_CLAIMS'});
 await assert.rejects(f.adapter.verify(f.token(),{...f.b,purpose:'CI_DISPATCH'}),{code:'S2_OIDC_BINDING'});
 assert.equal(f.jobCalls(),0);
});
test('OIDC denies untrusted key URL, wrong algorithm/signature, unknown kid',async()=>{
 const f=oidcFixture();
 for(const h of [{jku:'https://evil.example'},{x5u:'https://evil.example'},{alg:'none'}])await assert.rejects(f.adapter.verify(f.token({},h),f.b),{code:'S2_OIDC_HEADER'});
 await assert.rejects(f.adapter.verify(f.token({}, {},next.privateKey),f.b),{code:'S2_OIDC_SIGNATURE'});
 await assert.rejects(f.adapter.verify(f.token({}, {kid:'unknown'}),f.b),{code:'S2_OIDC_KID'});
});
test('OIDC denies expired, future, overlong tokens and stale or mismatched job proof',async()=>{
 const f=oidcFixture();
 for(const edit of [{exp:now},{iat:now+1},{nbf:now+1},{exp:now+900},{iat:now-301}])await assert.rejects(f.adapter.verify(f.token(edit),f.b),{code:'S2_OIDC_FRESHNESS'});
 for(const edit of [{status:'UNKNOWN'},{observedAt:now-31},{jobId:'999'},{workflowSha:'f'.repeat(40)}]){f.setJob(edit);await assert.rejects(f.adapter.verify(f.token(),f.b),{code:'S2_OIDC_JOB'});}
});
test('OIDC JWKS rotates on demand; expired cache never substitutes for missing key',async()=>{
 const f=oidcFixture();await f.adapter.verify(f.token(),f.b);
 f.setKeys([{...next.publicKey.export({format:'jwk'}),kid:'k2',alg:'RS256',use:'sig'}]);
 await f.adapter.verify(f.token({}, {kid:'k2'},next.privateKey),f.b);
 assert.equal(f.calls(),2);await assert.rejects(f.adapter.verify(f.token(),f.b),{code:'S2_OIDC_KID'});
});
test('OIDC malformed JWKS and failed key refresh deny without fallback',async()=>{
 const f=oidcFixture();await f.adapter.verify(f.token(),f.b);f.setKeys([]);f.advance(301);
 await assert.rejects(f.keyPort.get('k1'),{code:'S2_OIDC_KEYS'});
});

test('OIDC rejects an otherwise matching job without independent exclusive single-job workflow proof',async()=>{
 const f=oidcFixture();for(const edit of [{isolatedWorkflowVerified:false},{exclusiveOidcJob:false},{workflowJobCount:2},{workflowJobCount:undefined}]){
  f.setJob(edit);await assert.rejects(f.adapter.verify(f.token(),f.b),{code:'S2_OIDC_JOB'});
 }
});
test('OIDC snapshots admission before asynchronous key lookup, rejects later unsigned substitutions',async()=>{
 const f=oidcFixture(),token=f.token(),original=f.b.payloadDigest;
 const p=f.adapter.verify(token,f.b);f.b.payloadDigest='f'.repeat(64);f.b.executor.repositoryId='9';
 const result=await p;assert.equal(result.payloadDigest,original);assert.equal(result.repositoryId,'1234');
});
test('App denies a shortened current grant after token mint instead of returning nearly expired credentials',async()=>{
 const f=appFixture();let calls=0;
 const prior=f.options.checkCurrentGrant;
 f.options.checkCurrentGrant=async q=>{const g=await prior(q);calls++;return calls>=3?{...g,expiresAt:now+5}:g;};
 await assert.rejects(createAppTokenIssuer(f.options).getToken(),{code:'S2_APP_GRANT'});
});
