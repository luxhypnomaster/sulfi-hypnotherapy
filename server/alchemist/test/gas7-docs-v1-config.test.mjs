import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveMvpInstallerPin,sourceFingerprint,deployMvp} from '../coordinator/deploy-dormant.mjs';
import {commissionGas7} from '../../../scripts/alchemist/greenfield-genesis.mjs';
const runtime='2b3554440d9092e90db0b96ab14d31a244af7bfb', installer='a'.repeat(40), seal='b'.repeat(64);
const clone=x=>JSON.parse(JSON.stringify(x));
const config={fullSourceVerified:true,ownerSubject:'owner',ownerEmail:'owner@example.test',
 ciAudience:'ci.apps.googleusercontent.com',androidWebAudience:'android.apps.googleusercontent.com',
 projectFolderId:'folder',sourceSha:runtime,gas7ProvisioningDigest:seal};
const originalManifest={timeZone:'Etc/UTC',runtimeVersion:'V8',
 webapp:{executeAs:'USER_DEPLOYING',access:'ANYONE_ANONYMOUS'},
 dependencies:{enabledAdvancedServices:[{userSymbol:'Drive',version:'v3',serviceId:'drive'}]},
 oauthScopes:['https://www.googleapis.com/auth/drive','https://www.googleapis.com/auth/script.external_request']};
function files(m){
 return [...['CoordinatorMvpBundle','RsaVendor','GoogleJwt','Router','Bootstrap','Legacy'].map(name=>({name,type:'SERVER_JS',source:'// '+name})),
 {name:'InitialConfig',type:'SERVER_JS',source:'var AlchemistInitialConfig='+JSON.stringify(config)+';\n'},
 {name:'appsscript',type:'JSON',source:JSON.stringify(m)}];
}
function fixture(change=()=>{},mode='INSTALL'){
 const old=files(originalManifest),m=clone(originalManifest);
 m.dependencies.enabledAdvancedServices.push({userSymbol:'Docs',version:'v1',serviceId:'docs'});change(m);
 const candidate={profile:'gas7-mvp-v1',sourceSha:runtime,files:files(m)};
 const approval={mode,manifestChange:'ADD_DOCS_V1',sourceSha:runtime,installerSha:installer,
  scriptId:'script',deploymentId:'deployment',previousVersion:10,previousVersionHash:sourceFingerprint(old),
  previousHeadHash:sourceFingerprint(old),candidateHash:sourceFingerprint(candidate.files),
  provisioningDigest:seal,initializeOwner:true,...(mode==='INSTALL'?{}:{resumeVersion:11})};
 const events=[],versions=[{versionNumber:10,description:'old'}];let head=old,active=10;
 if(mode!=='INSTALL'){head=candidate.files;active=mode==='RESUME'?11:10;versions.push({versionNumber:11,description:'existing'});}
 const api={inspect:async()=>({scriptId:'script',deploymentId:'deployment',ownerVerified:true,privateVerified:true}),
  readVersionFiles:async(_id,n)=>clone(n===10?old:candidate.files),readHeadFiles:async()=>clone(head),
  readDeployment:async()=>({id:'deployment',versionNumber:active,executeAs:'USER_DEPLOYING',access:'ANYONE_ANONYMOUS',endpoint:'endpoint'}),
  versions:async()=>clone(versions),checkpoint:async()=>{},
  health:async()=>({ok:true,status:200,result:{gas7SourceSha:runtime,gas7Mode:'MVP_MANUAL_CANDIDATE'}}),
  initialize:async()=>{events.push('initialize');return {state:'CONFIGURED',sourceSha:runtime,registryState:'ACTIVE',genesis:'CREATED',profilePresent:true,noncePresent:true};}};
 if(mode==='INSTALL'){api.pushExistingSource=async(_id,f)=>{events.push('push');head=clone(f);};
  api.createVersion=async(_id,description)=>{events.push('version');versions.push({versionNumber:11,description});return 11;};}
 if(mode!=='RESUME')api.updateExistingDeployment=async(_id,_did,n)=>{events.push('activate');active=n;};
 const run=()=>deployMvp(api,{candidate,pinnedTarget:{scriptId:'script'},approval,installerSha:installer});
 return {old,candidate,approval,api,events,run};
}
test('exact manifest-only v10 configuration update uses the existing target once',async()=>{
 const f=fixture();const r=await f.run();assert.equal(r.version,11);
 assert.equal(r.configuration.registryState,'ACTIVE');assert.deepEqual(f.events,['push','version','activate','initialize']);
});
test('immutable Docs version RESUME exposes no deployment writes',async()=>{
 const f=fixture(()=>{},'RESUME');assert.equal((await f.run()).version,11);assert.deepEqual(f.events,['initialize']);
});
test('ACTIVATE_EXISTING does not push or create',async()=>{
 const f=fixture(()=>{},'ACTIVATE_EXISTING');await f.run();assert.deepEqual(f.events,['activate','initialize']);
});
for(const [name,mutate] of [
 ['scope addition',m=>m.oauthScopes.push('https://www.googleapis.com/auth/documents')],
 ['scope removal',m=>m.oauthScopes.pop()],
 ['scope reorder',m=>m.oauthScopes.reverse()],
 ['webapp access',m=>m.webapp.access='MYSELF'],
 ['executeAs',m=>m.webapp.executeAs='USER_ACCESSING'],
 ['timezone',m=>m.timeZone='Europe/Berlin'],
 ['runtime',m=>m.runtimeVersion='DEPRECATED_ES5'],
 ['extra library',m=>m.dependencies.libraries=[{libraryId:'other'}]],
 ['Docs alias',m=>m.dependencies.enabledAdvancedServices[1].userSymbol='Other'],
 ['Docs version',m=>m.dependencies.enabledAdvancedServices[1].version='v2'],
 ['duplicate Docs',m=>m.dependencies.enabledAdvancedServices.push(clone(m.dependencies.enabledAdvancedServices[1]))],
 ['Drive removal',m=>m.dependencies.enabledAdvancedServices.shift()],
 ['Drive replacement',m=>m.dependencies.enabledAdvancedServices[0].version='v2'],
 ['unknown manifest property',m=>m.extra=true]
])test('reject '+name+' before any mutation',async()=>{
 const f=fixture(mutate);await assert.rejects(f.run,/MVP_PREVIOUS_VERSION_OR_SCOPE_MISMATCH/);assert.deepEqual(f.events,[]);
});
for(const name of ['CoordinatorMvpBundle','InitialConfig','Router','Legacy'])test('reject nonmanifest change: '+name,async()=>{
 const f=fixture();f.candidate.files.find(x=>x.name===name).source+=' ';
 f.approval.candidateHash=sourceFingerprint(f.candidate.files);
 await assert.rejects(f.run,/MVP_DOCS_NONMANIFEST_CHANGE/);assert.deepEqual(f.events,[]);
});
test('no approval for Docs transition means no change',async()=>{
 const f=fixture();delete f.approval.manifestChange;f.approval.installerSha=runtime;
 await assert.rejects(deployMvp(f.api,{candidate:f.candidate,pinnedTarget:{scriptId:'script'},approval:f.approval,installerSha:runtime}),/MVP_PREVIOUS_VERSION_OR_SCOPE_MISMATCH/);assert.deepEqual(f.events,[]);
});
for(const [name,mutate] of [
 ['wrong prior version',a=>a.previousVersion=9],
 ['wrong runtime SHA',a=>a.sourceSha='c'.repeat(40)],
 ['mismatched baseline',a=>a.previousHeadHash='c'.repeat(64)],
 ['missing seal',a=>delete a.provisioningDigest],
 ['no commissioning approval',a=>a.initializeOwner=false],
 ['unknown exception',a=>a.manifestChange='ANY']
])test('reject '+name,()=>{
 const f=fixture();mutate(f.approval);
 assert.throws(()=>resolveMvpInstallerPin(f.approval,installer),/MVP_(DOCS_EXACT_APPROVAL_REQUIRED|MANIFEST_CHANGE_DENIED)/);
});
test('reject candidate hash drift',async()=>{
 const f=fixture();f.approval.candidateHash='c'.repeat(64);await assert.rejects(f.run,/MVP_CANDIDATE_MISMATCH/);assert.deepEqual(f.events,[]);
});
test('Docs API 403 at protected inspect prevents apply, nonce creation and genesis',async()=>{
 const events=[];
 await assert.rejects(commissionGas7({sourceSha:runtime,provisioning:{plan:{profile:{mode:'MVP_MANUAL'}},record:{}},
 initializeOwner:true,qualify:async()=>{},inspect:async()=>{throw Error('AUTHORITY_HTTP_403');},
 apply:async()=>events.push('apply'),bootstrap:async()=>events.push('genesis'),newNonce:()=>events.push('nonce')}),/AUTHORITY_HTTP_403/);
 assert.deepEqual(events,[]);
});
test('Docs failure after activation does not claim configuration success',async()=>{
 const f=fixture();f.api.initialize=async()=>{f.events.push('inspect');throw Error('AUTHORITY_HTTP_403');};
 await assert.rejects(f.run,/AUTHORITY_HTTP_403/);assert.deepEqual(f.events,['push','version','activate','inspect']);
});
