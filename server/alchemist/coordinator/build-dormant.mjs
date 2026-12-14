// Deterministic isolated GAS7 build; never reads credentials or deploys.
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const hash=s=>createHash('sha256').update(s).digest('hex');
const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const fail=code=>{throw Error(code);};
// Shared by the generated GAS bridge and the deployment client. Return only
// bounded machine codes, never a native exception or provider response body.
export function gas7ProvisionDiagnosticCode(code){
  if(typeof code!=='string'||/[\r\n]/.test(code))return null;
  return /^(?:(?:GAS7_PROVISION_|AUTHORITY_)[A-Z_]{1,64}|AUTHORITY_HTTP_[45][0-9]{2})$/.test(code)?code:null;
}
const pinnedManifest={timeZone:'Etc/UTC',runtimeVersion:'V8',
  webapp:{executeAs:'USER_DEPLOYING',access:'ANYONE_ANONYMOUS'},
  dependencies:{enabledAdvancedServices:[{userSymbol:'Drive',version:'v3',serviceId:'drive'}]},
  oauthScopes:['https://www.googleapis.com/auth/drive','https://www.googleapis.com/auth/script.external_request']};
// Same candidate scope profile as historical GAS6; actual live manifest/grants must
// be verified before push. No new trigger scope or service calls in dormant code.
function moduleSource(name,globalName,imports,exports){
  let s=read(name);
  for(const [old,newText] of imports){if(!s.includes(old))fail('BUILD_IMPORT_CHANGED');s=s.replace(old,newText);}
  s=s.replace(/^export function /gm,'function ');
  if(/^\s*(import|export)\s/m.test(s))fail('BUILD_UNSUPPORTED_MODULE_SYNTAX');
  return 'var '+globalName+' = (function(){\n'+s+'\nreturn {'+exports.join(',')+'};\n})();\n';
}
export function buildDormant(sourceSha){
  if(!/^[a-f0-9]{40}$/.test(sourceSha||''))fail('SOURCE_SHA_REQUIRED');
  const bundle=moduleSource('core.mjs','Gas7Core',[],['createCoordinatorCore'])
    +moduleSource('storage.mjs','Gas7Storage',[["import {createCoordinatorCore} from './core.mjs';","const {createCoordinatorCore}=Gas7Core;"]],['createSnapshotStore','createGasStorePort','validateSnapshot'])
    +moduleSource('orchestration.mjs','Gas7Orchestration',[],['createOrchestrator'])
    +moduleSource('runtime.mjs','Gas7Runtime',[["import {createOrchestrator} from './orchestration.mjs';","const {createOrchestrator}=Gas7Orchestration;"]],['createCycleBudget','runCoordinatorTick','createBudgetedFetch'])
    +moduleSource('recovery-policy.mjs','Gas7RecoveryPolicy',[],['createRecoveryPolicy'])
    +moduleSource('cf1-contract.mjs','Gas7Cf1Contract',[],['createCf1Contract'])
    +moduleSource('cf1-diagnostics.mjs','Gas7Cf1Diagnostics',[],['createCf1Diagnostics'])
    +moduleSource('passive-observer.mjs','Gas7PassiveObserver',[],['createPassiveObserver'])
    +moduleSource('passive-gas-runtime.mjs','Gas7PassiveRuntime',[],['createOnrezaServingReader','createPassiveRecordStore','createPassiveGasRuntime'])
    +moduleSource('cf1-journal.mjs','Gas7Cf1Journal',[],['createCf1Journal'])
    +moduleSource('cf1-wake.mjs','Gas7Cf1Wake',[],['createCf1WakePlanner'])
    +moduleSource('cf1-schedule.mjs','Gas7Cf1Schedule',[],['createCf1Schedule'])
    +moduleSource('cf1-notices.mjs','Gas7Cf1Notices',[],['createCf1Notices'])
    +moduleSource('cf1-executor.mjs','Gas7Cf1Executor',[],['createCf1ExecutorDescriptors'])
    +moduleSource('cf1-coordinator.mjs','Gas7Cf1Coordinator',[],['createCf1Coordinator'])
    +moduleSource('cf1-store.mjs','Gas7Cf1Store',[],['createCf1SnapshotStore'])
    +moduleSource('cf1-checkpoint.mjs','Gas7Cf1Checkpoint',[],['createCf1Checkpoint'])
    +moduleSource('cf1-receiver.mjs','Gas7Cf1Receiver',[],['createCf1ReceiverGate'])
    +moduleSource('cf1-test-plan.mjs','Gas7Cf1TestPlan',[],['createCf1SyntheticTestPlan'])
    +moduleSource('s2-admission-store.mjs','Gas7S2AdmissionStore',[],['createS2AdmissionStore'])
    +moduleSource('s2-github-adapter.mjs','Gas7S2GithubAdapter',[],['createS2GithubAdapter'])
    +moduleSource('s2-synthetic-exchange.mjs','Gas7S2SyntheticExchange',[],['createS2SyntheticExchange'])
    +moduleSource('s2-wire-receiver.mjs','Gas7S2WireReceiver',[],['createS2WireReceiver'])
    +moduleSource('s2-provider-binding.mjs','Gas7S2ProviderBinding',[],['createS2ProviderBinding'])
    +moduleSource('s2-joint-receiver.mjs','Gas7S2JointReceiver',[],['createS2JointReceiver']);
  // Intentionally no activation path. No access to queue, properties, network, or secrets.
  const runtime='var GAS7_RELEASE = '+JSON.stringify(sourceSha)+';\n'+
    'function gas7Json_(v){return ContentService.createTextOutput(JSON.stringify(v)).setMimeType(ContentService.MimeType.JSON);}\n'+
    'function doGet(e){if(e && e.parameter && e.parameter.op==="health")return gas7Json_({ok:true,service:"GAS7",mode:"DORMANT",sourceSha:GAS7_RELEASE,operational:false});return gas7Json_({ok:false,code:"DORMANT_DENIED"});}\n'+
    'function doPost(e){return gas7Json_({ok:false,code:"DORMANT_DENIED"});}\n'+
    'function gas7ScheduledTick(){return {ok:false,code:"DORMANT_DENIED"};}\n';
  const files=[{name:'CoordinatorBundle',type:'SERVER_JS',source:bundle},
    {name:'CoordinatorDormant',type:'SERVER_JS',source:runtime},
    {name:'appsscript',type:'JSON',source:JSON.stringify(pinnedManifest,null,2)+'\n'}];
  return {sourceSha,profile:'gas7-dormant-v1',files,hashes:files.map(f=>({name:f.name,type:f.type,sha256:hash(f.source)}))};
}
// Explicit passive-only packaging, not activation. Do not pass this profile to deployDormant.
export function buildPassive(sourceSha){
  if(!/^[a-f0-9]{40}$/.test(sourceSha||''))fail('SOURCE_SHA_REQUIRED');
  const bundle=moduleSource('core.mjs','Gas7Core',[],['createCoordinatorCore'])
    +moduleSource('storage.mjs','Gas7Storage',[["import {createCoordinatorCore} from './core.mjs';","const {createCoordinatorCore}=Gas7Core;"]],['createGasStorePort'])
    +moduleSource('cf1-contract.mjs','Gas7Cf1Contract',[],['createCf1Contract'])
    +moduleSource('cf1-diagnostics.mjs','Gas7Cf1Diagnostics',[],['createCf1Diagnostics'])
    +moduleSource('passive-observer.mjs','Gas7PassiveObserver',[],['createPassiveObserver'])
    +moduleSource('passive-gas-runtime.mjs','Gas7PassiveRuntime',[],['createPassiveGasRuntime']);
  const runtime='var GAS7_RELEASE = '+JSON.stringify(sourceSha)+';\n'+"// Passive-only candidate. The existing private deployment must supply all\n// four independently approved bindings. Do not initialize any authority here.\nfunction gas7Passive_(){\n  if(typeof gas7ApprovedPassiveProfile_!==\"function\"||typeof gas7ReadApprovedProviderCredential_!==\"function\"||typeof gas7AdmitProviderRead_!==\"function\"||typeof gas7VerifyCurrentMaster_!==\"function\")throw Error(\"PASSIVE_BINDING_REQUIRED\");\n  var p=gas7ApprovedPassiveProfile_();\n  if(!p||p.mode!==\"PASSIVE\"||p.sourceSha!==GAS7_RELEASE||typeof p.triggerUid!==\"string\"||!p.triggerUid)throw Error(\"PASSIVE_BINDING_REQUIRED\");\n  var port=Gas7Storage.createGasStorePort({LockService:LockService,PropertiesService:PropertiesService,Utilities:Utilities});\n  var contract=Gas7Cf1Contract.createCf1Contract(port.sha256);\n  return {profile:p,runtime:Gas7PassiveRuntime.createPassiveGasRuntime({targetRef:p.targetRef,environmentId:p.environmentId,UrlFetchApp:UrlFetchApp,storePort:port,readCredential:gas7ReadApprovedProviderCredential_,admitProvider:gas7AdmitProviderRead_,verifyCurrentMaster:gas7VerifyCurrentMaster_,observerFactory:Gas7PassiveObserver.createPassiveObserver,diagnosticClassifier:Gas7Cf1Diagnostics.createCf1Diagnostics(contract).classify})};\n}\nfunction gas7Json_(v){return ContentService.createTextOutput(JSON.stringify(v)).setMimeType(ContentService.MimeType.JSON);}\nfunction doGet(e){if(e&&e.parameter&&e.parameter.op===\"health\")return gas7Json_({ok:true,service:\"GAS7\",mode:\"PASSIVE_CANDIDATE\",sourceSha:GAS7_RELEASE,operational:false});return gas7Json_({ok:false,status:403,error:{code:\"OBSERVER_ACCESS_DENIED\"}});}\nfunction doPost(e){\n  try{\n    if(!e||!e.postData||typeof e.postData.type!==\"string\"||e.postData.type.split(\";\")[0]!==\"application/json\"||typeof e.postData.contents!==\"string\"||e.postData.contents.length>12000)return gas7Json_({ok:false,status:422,error:{code:\"INVALID_ENVELOPE\"}});\n    var r=JSON.parse(e.postData.contents);\n    if(!r||r.operation!==\"gas7.status\")return gas7Json_({ok:false,status:403,error:{code:\"OBSERVER_ACCESS_DENIED\"}});\n    return gas7Json_(gas7Passive_().runtime.status(r));\n  }catch(_){return gas7Json_({ok:false,status:503,error:{code:\"OBSERVER_UNAVAILABLE\"}});}\n}\nfunction gas7ScheduledTick(e){try{var r=gas7Passive_();if(!e||String(e.triggerUid)!==r.profile.triggerUid)return {ok:false,code:\"PASSIVE_TRIGGER_DENIED\"};r.runtime.scheduledTick();return {ok:true,code:\"OBSERVATION_CHECKED\"};}catch(_){return {ok:false,code:\"OBSERVER_UNAVAILABLE\"};}}\n";
  const files=[{name:'CoordinatorBundle',type:'SERVER_JS',source:bundle},{name:'CoordinatorPassive',type:'SERVER_JS',source:runtime},{name:'appsscript',type:'JSON',source:JSON.stringify(pinnedManifest,null,2)+'\n'}];
  return {sourceSha,profile:'gas7-passive-candidate-v1',files,hashes:files.map(f=>({name:f.name,type:f.type,sha256:hash(f.source)}))};
}

// MVP overlay for the EXISTING GAS source: do not replace legacy Router/manifest.
// Use together with server/alchemist/src/Router.js from the same commit.
// No private bindings, secret values or live deployment are generated here.
export function buildMvpOverlay(sourceSha){
  if(!/^[a-f0-9]{40}$/.test(sourceSha||''))fail('SOURCE_SHA_REQUIRED');
  const bundle=moduleSource('core.mjs','Gas7Core',[],['createCoordinatorCore'])
    +moduleSource('storage.mjs','Gas7Storage',[["import {createCoordinatorCore} from './core.mjs';","const {createCoordinatorCore}=Gas7Core;"]],['createGasStorePort','createSnapshotStore'])
    +moduleSource('cf1-contract.mjs','Gas7Cf1Contract',[],['createCf1Contract'])
    +moduleSource('cf1-diagnostics.mjs','Gas7Cf1Diagnostics',[],['createCf1Diagnostics'])
    +moduleSource('passive-observer.mjs','Gas7PassiveObserver',[],['createPassiveObserver'])
    +moduleSource('passive-gas-runtime.mjs','Gas7PassiveRuntime',[],['createPassiveGasRuntime','providerReadPermissions'])
    +moduleSource('drive-authority.mjs','Gas7DriveAuthority',[],['createGas7AuthorityStore'])
    +moduleSource('onreza-manual.mjs','Gas7OnrezaManual',[],['createOnrezaManualControl'])
    +moduleSource('r1-authority-codec.mjs','Gas7R1Authority',[],['createR1AuthorityCodec'])
    +moduleSource('gas7-effect-protocol.mjs','Gas7EffectProtocol',[],['createGas7EffectState'])
    +moduleSource('gas7-master-proof.mjs','Gas7MasterProof',[],['createGas7MasterProof','createGas7ProofPrimitives'])
    +moduleSource('gas7-enrollment-offers.mjs','Gas7EnrollmentOffers',[],['createGas7EnrollmentOffers'])
    +moduleSource('mvp-private-bindings.mjs','Gas7MvpBindings',[
      ["import {providerReadPermissions} from './passive-gas-runtime.mjs';","const {providerReadPermissions}=Gas7PassiveRuntime;"]
    ],['createGas7PrivateBindings','provisionGas7'])
    +moduleSource('mvp-manual-runtime.mjs','Gas7MvpManual',[
      ["import {createCoordinatorCore} from './core.mjs';","const {createCoordinatorCore}=Gas7Core;"],
      ["import {createSnapshotStore} from './storage.mjs';","const {createSnapshotStore}=Gas7Storage;"],
      ["import {createOnrezaManualControl} from './onreza-manual.mjs';","const {createOnrezaManualControl}=Gas7OnrezaManual;"]
    ],['createMvpManualRuntime'])
    +moduleSource('deploy-gateway-control.mjs','Gas7GatewayControl',[],['createGatewayControl'])
    +moduleSource('mvp-gas-runtime.mjs','Gas7MvpRuntime',[
      ["import {createGas7AuthorityStore} from './drive-authority.mjs';","const {createGas7AuthorityStore}=Gas7DriveAuthority;"],
      ["import {createPassiveGasRuntime} from './passive-gas-runtime.mjs';","const {createPassiveGasRuntime}=Gas7PassiveRuntime;"],
      ["import {createPassiveObserver} from './passive-observer.mjs';","const {createPassiveObserver}=Gas7PassiveObserver;"],
      ["import {createCf1Contract} from './cf1-contract.mjs';","const {createCf1Contract}=Gas7Cf1Contract;"],
      ["import {createCf1Diagnostics} from './cf1-diagnostics.mjs';","const {createCf1Diagnostics}=Gas7Cf1Diagnostics;"],
      ["import {createMvpManualRuntime} from './mvp-manual-runtime.mjs';","const {createMvpManualRuntime}=Gas7MvpManual;"],
      ["import {createR1AuthorityCodec} from './r1-authority-codec.mjs';","const {createR1AuthorityCodec}=Gas7R1Authority;"],
      ["import {createGas7EffectState} from './gas7-effect-protocol.mjs';","const {createGas7EffectState}=Gas7EffectProtocol;"],
      ["import {createGas7MasterProof,createGas7ProofPrimitives} from './gas7-master-proof.mjs';","const {createGas7MasterProof,createGas7ProofPrimitives}=Gas7MasterProof;"],
      ["import {createGas7EnrollmentOffers} from './gas7-enrollment-offers.mjs';","const {createGas7EnrollmentOffers}=Gas7EnrollmentOffers;"],
      ["import {createOnrezaManualControl} from './onreza-manual.mjs';","const {createOnrezaManualControl}=Gas7OnrezaManual;"],
      ["import {createGatewayControl} from './deploy-gateway-control.mjs';","const {createGatewayControl}=Gas7GatewayControl;"]
    ],['createMvpGasRuntime']);
  const bridge='var GAS7_MVP_SOURCE = '+JSON.stringify(sourceSha)+';\n'+
    'function gas7MvpRuntime_(){var port=Gas7Storage.createGasStorePort({LockService:LockService,PropertiesService:PropertiesService,Utilities:Utilities});var primitives=Gas7MasterProof.createGas7ProofPrimitives(Object.assign({Utilities:Utilities,nonceSeed:port.get("gas7.mvp.nonceSeed.v1")},AlchemistRsa.gas7ProofCrypto()));var b=Gas7MvpBindings.createGas7PrivateBindings({storePort:port,ScriptApp:ScriptApp,Drive:Drive,sourceSha:GAS7_MVP_SOURCE,verifyMachineIdentity:AlchemistJwt.verifyMachineIdentity,initialConfig:typeof AlchemistInitialConfig==="undefined"?null:AlchemistInitialConfig,primitives:primitives});return Gas7MvpRuntime.createMvpGasRuntime(Object.assign({},b,{Drive:Drive,UrlFetchApp:UrlFetchApp,ScriptApp:ScriptApp,storePort:port,proofPrimitives:primitives,verifyGoogle:AlchemistJwt.verifyR1Identity,verifyMachineIdentity:AlchemistJwt.verifyMachineIdentity}));}\n'+
    gas7ProvisionDiagnosticCode.toString()+'\n'+
    `function gas7Provision_(credential,parameters){
      var ownerVerified=false, nativeCode='GAS7_PROVISION_STORE_NATIVE';
      try{
        AlchemistBootstrap.verifiedOwner(credential);
        ownerVerified=true;
        var port=Gas7Storage.createGasStorePort({LockService:LockService,PropertiesService:PropertiesService,Utilities:Utilities});
        nativeCode='GAS7_PROVISION_RUNTIME_NATIVE';
        if(ScriptApp.getScriptId()!=='1810esAOGDfsUf6EYdT9y7uY5_v0dzBmb5YSfwPZkxtZJsKw_ByEre0Vc')
          throw Error('GAS7_PROVISION_TARGET_DENIED');
        return Gas7MvpBindings.provisionGas7({storePort:port,sourceSha:GAS7_MVP_SOURCE,
          initialConfig:AlchemistInitialConfig,parameters:parameters,inspectRegistry:function(profile){
            nativeCode='GAS7_PROVISION_REGISTRY_NATIVE';
            var codec=Gas7R1Authority.createR1AuthorityCodec({ownerSubject:profile.ownerSubject});
            var result=Gas7DriveAuthority.createGas7AuthorityStore({
              Drive:Drive,UrlFetchApp:UrlFetchApp,ScriptApp:ScriptApp,
              storePort:Object.assign({},port,{withLock:function(fn){return fn();}}),
              profile:profile,normalizeAuthority:codec.normalizeAuthority,
              admitBootstrap:function(){return false;},admitMutation:function(){return false;}
            }).inspectProvisioning();
            nativeCode='GAS7_PROVISION_RUNTIME_NATIVE';
            return result;
          }});
      }catch(e){
        if(!ownerVerified){
          if(e&&e.status&&e.code)throw e;
          AlchemistCatalog.fail(503,'GAS7_PROVISION_BLOCKED');
        }
        var message=e&&e.message;
        var code=message==='STORE_BUSY'?'GAS7_PROVISION_STORE_BUSY':gas7ProvisionDiagnosticCode(message);
        AlchemistCatalog.fail(503,code||nativeCode);
      }
    }\n`+
    'function gas7MvpStatus_(r){try{return gas7MvpRuntime_().dispatch(r);}catch(_){return {ok:false,status:503,error:{code:"GAS7_BINDING_REQUIRED"}};}}\n';
  // Legacy vendor is an IIFE: its KJUR/KEYUTIL are not GAS globals.
  // Replace only the adapter return; keep the pinned upstream bytes unchanged.
  const rsaTail="return {decode: b64utoutf8, verify: function (token, cert) {return KJUR.jws.JWS.verify(token, cert, ['RS256']);}};";
  const rawVendor=read('../../google_apps_script/vendor/jsrsasign.js');
  if(rawVendor.indexOf(rsaTail)<0||rawVendor.indexOf(rsaTail)!==rawVendor.lastIndexOf(rsaTail))fail('MVP_RSA_VENDOR_CONTEXT');
  const vendor=rawVendor.replaceAll('SulfiRsa','AlchemistRsa').replace(rsaTail,
    "return {decode:b64utoutf8,verify:function(token,cert){return KJUR.jws.JWS.verify(token,cert,['RS256']);},gas7ProofCrypto:function(){return {KJUR:KJUR,KEYUTIL:KEYUTIL};}};");
  const files=[{name:'CoordinatorMvpBundle',type:'SERVER_JS',source:bundle+bridge},
    {name:'RsaVendor',type:'SERVER_JS',source:vendor}];
  return {sourceSha,profile:'gas7-mvp-overlay-v1',files,hashes:files.map(f=>({name:f.name,type:f.type,sha256:hash(f.source)}))};
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const out=resolve(process.argv[2]||'build/gas7-dormant'),candidate=process.argv[4]==='--mvp-overlay'?buildMvpOverlay(process.argv[3]):process.argv[4]==='--passive'?buildPassive(process.argv[3]):buildDormant(process.argv[3]);
  // Fail rather than reusing a directory with stale sources.
  mkdirSync(out,{recursive:false});mkdirSync(join(out,'source'));
  for(const f of candidate.files)writeFileSync(join(out,'source',f.name+(f.type==='JSON'?'.json':'.js')),f.source,{flag:'wx'});
  writeFileSync(join(out,'SOURCE_HASHES.json'),JSON.stringify({profile:candidate.profile,sourceSha:candidate.sourceSha,files:candidate.hashes},null,2)+'\n',{flag:'wx'});
  console.log((candidate.profile==='gas7-mvp-overlay-v1'?'GAS7_MVP_OVERLAY_BUILD_ONLY ':candidate.profile==='gas7-dormant-v1'?'GAS7_DORMANT_BUILD_ONLY ':'GAS7_PASSIVE_BUILD_ONLY ')+candidate.sourceSha+'; no cloud access');
}
