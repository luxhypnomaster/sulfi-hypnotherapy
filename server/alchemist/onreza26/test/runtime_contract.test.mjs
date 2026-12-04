import test from 'node:test';
import assert from 'node:assert/strict';
import {expectedPolicy,parseNode,compatibleNode,checkRuntime} from '../runtime-policy.mjs';
import {inspectRuntime} from '../runtime-check.mjs';
export function runtimeScenarios(checkRuntime,expectedPolicy,compatibleNode,parseNode,check){
 const base={policy:{...expectedPolicy},packageEngine:'24',lockEngine:'24',nodeVersionFile:'24.22.3\n',toml:'[build]\ncommand = "npm run build"\n[deploy]\nruntime = "node"\n',actualNode:'24.22.3'};
 let count=0;
 const t=(patch,code)=>{const r=checkRuntime({...base,...patch});check(r.status===(code?'BLOCKED':'PASS'));check(r.providerAdmission==='NOT_ATTESTED');if(code)check(r.issues.includes(code));count++;};
 t({});t({actualNode:'24.19.0'});t({actualNode:'v24.99.0'});
 for(const version of ['22.16.0','26.0.0','24.18.99','24.19.0-rc.1','24','24.19','24.019.0','24.9007199254740999.0',null])t({actualNode:version},'LOCAL_NODE_INCOMPATIBLE');
 t({policy:{...expectedPolicy,minimumNode:'22.0.0'}},'CONTRACT_DRIFT');
 t({policy:null},'CONTRACT_DRIFT');t({packageEngine:'>=24.19.0 <25'},'PACKAGE_ENGINE_DRIFT');
 t({lockEngine:'>=24.19.0 <25'},'LOCK_ENGINE_DRIFT');t({nodeVersionFile:'24\n'},'RUNNER_PIN_DRIFT');
 t({toml:'[deploy]\nruntime = "bun"\n'},'COMPUTE_RUNTIME_DRIFT');
 t({toml:'[build]\nruntime = "node"\n'},'COMPUTE_RUNTIME_DRIFT');
 t({toml:'[deploy]\nruntime = "node"\nruntime = "node"\n'},'COMPUTE_RUNTIME_DRIFT');
 t({mode:'runner'});t({mode:'runner',actualNode:'24.22.4'},'RUNNER_NODE_PIN_MISMATCH');
 t({mode:'provider'},'PROVIDER_READBACK_MISSING');
 t({mode:'provider',providerSelector:'24',providerActual:'24.22.3'});
 t({mode:'provider',providerSelector:'>=24.19.0 <25',providerActual:'24.22.3'},'PROVIDER_SELECTOR_REVIEW_REQUIRED');
 t({mode:'provider',providerSelector:'24',providerActual:'26.0.0'},'PROVIDER_NODE_INCOMPATIBLE');
 t({mode:'provider',providerSelector:'24',providerActual:'24.18.0'},'PROVIDER_NODE_INCOMPATIBLE');
 t({mode:'unexpected'},'UNKNOWN_MODE');
 check(!compatibleNode('24.18.0'));check(parseNode('24.22.3').join('.')==='24.22.3');count+=2;
 return count;
}
test('runtime policy controlled scenarios',()=>assert.equal(runtimeScenarios(checkRuntime,expectedPolicy,compatibleNode,parseNode,assert.ok),30));
test('real source and current Node meet build policy',async()=>assert.deepEqual((await inspectRuntime()).issues,[]));
