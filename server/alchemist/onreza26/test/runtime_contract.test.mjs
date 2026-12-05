import test from 'node:test';
import assert from 'node:assert/strict';
import {expectedPolicy,parseNode,compatibleNode,checkRuntime} from '../runtime-policy.mjs';
import {inspectRuntime} from '../runtime-check.mjs';
export function runtimeScenarios(checkRuntime,expectedPolicy,compatibleNode,parseNode,check){
 const base={policy:{...expectedPolicy},packageEngine:'>=24.19.0 <25',lockEngine:'>=24.19.0 <25',nodeVersionFile:'24.22.3\n',toml:'[build]\ncommand = "npm run build"\n[deploy]\nruntime = "node"\n',actualNode:'24.22.3'};
 let count=0;
 const t=(patch,code)=>{const r=checkRuntime({...base,...patch});check(r.status===(code?'BLOCKED':'PASS'));check(r.providerAdmission==='NOT_ATTESTED');if(code)check(r.issues.includes(code));count++;};
 t({});t({actualNode:'24.19.0'});t({actualNode:'v24.99.0'});
 for(const version of ['22.16.0','26.0.0','24.18.99','24.19.0-rc.1','24','24.19','24.019.0','24.9007199254740999.0',null])t({actualNode:version},'LOCAL_NODE_INCOMPATIBLE');
 t({policy:{...expectedPolicy,minimumNode:'22.0.0'}},'CONTRACT_DRIFT');
 t({policy:null},'CONTRACT_DRIFT');t({packageEngine:'24'},'PACKAGE_ENGINE_DRIFT');
 t({lockEngine:'24'},'LOCK_ENGINE_DRIFT');t({nodeVersionFile:'24\n'},'RUNNER_PIN_DRIFT');
 t({toml:'[deploy]\nruntime = "bun"\n'},'COMPUTE_RUNTIME_DRIFT');
 t({toml:'[build]\nruntime = "node"\n'},'COMPUTE_RUNTIME_DRIFT');
 t({toml:'[deploy]\nruntime = "node"\nruntime = "node"\n'},'COMPUTE_RUNTIME_DRIFT');
 t({mode:'runner'});t({mode:'runner',actualNode:'24.22.4'},'RUNNER_NODE_PIN_MISMATCH');
 t({mode:'provider'},'PROVIDER_READBACK_MISSING');
 t({mode:'provider',providerSelector:'NODE_24',providerActual:'24.22.3'});
 for(const invalid of ['24','24.22.3','node-24','NODE','NODE_26','>=24.19.0 <25'])t({mode:'provider',providerSelector:invalid,providerActual:'24.22.3'},'PROVIDER_SELECTOR_REVIEW_REQUIRED');
 t({mode:'provider',providerSelector:'NODE_24',providerActual:'26.0.0'},'PROVIDER_NODE_INCOMPATIBLE');
 t({mode:'provider',providerSelector:'NODE_24',providerActual:'24.18.0'},'PROVIDER_NODE_INCOMPATIBLE');
 t({mode:'unexpected'},'UNKNOWN_MODE');
 t({curated:true,nestedPackageEngine:'>=24.19.0 <25',nestedLockEngine:'>=24.19.0 <25'});
 t({curated:true,nestedPackageEngine:'>=24.19.0 <25',nestedLockEngine:'24'},'CURATED_ENGINE_DRIFT');
 t({curated:true},'CURATED_ENGINE_DRIFT');
 t({toml:'[deploy]\nruntime = "node"\nruntime = \'bun\'\n'},'COMPUTE_RUNTIME_DRIFT');
 check(!compatibleNode('24.18.0'));check(parseNode('24.22.3').join('.')==='24.22.3');count+=2;
 return count;
}
test('runtime policy controlled scenarios',()=>assert.equal(runtimeScenarios(checkRuntime,expectedPolicy,compatibleNode,parseNode,assert.ok),39));
test('real source and current Node meet build policy',async()=>assert.deepEqual((await inspectRuntime()).issues,[]));

// Exercise the actual curated build template in an isolated synthetic workspace.
import {mkdtemp,cp,mkdir,readFile,writeFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
test('curated build records measured Node and fails closed before output on nested lock drift',async()=>{
 const root=await mkdtemp(join(tmpdir(),'p22-runtime-'));
 try{
  const source=new URL('../',import.meta.url);
  for(const name of ['runtime-policy.mjs','runtime-check.mjs','runtime-contract.json','.node-version','package.json','package-lock.json','onreza.toml','onreza.rules.toml'])await cp(new URL(name,source),join(root,name));
  await cp(new URL('runtime-curated-build.mjs',source),join(root,'build.mjs'));
  for(const dir of ['onreza26','experimental'])await mkdir(join(root,dir));
  for(const name of ['package.json','package-lock.json'])await cp(join(root,name),join(root,'onreza26',name));
  await writeFile(join(root,'runtime-manifest.json'),'{"version":2}');
  const lock=join(root,'onreza26','package-lock.json');
  const original=await readFile(lock,'utf8');
  const bad=JSON.parse(original);bad.packages[''].engines.node='24';
  await writeFile(lock,JSON.stringify(bad));
  const run=()=>spawnSync(process.execPath,['build.mjs'],{cwd:root,encoding:'utf8',timeout:30000});
  const rejected=run();assert.notEqual(rejected.status,0);assert.match(rejected.stderr,/CURATED_ENGINE_DRIFT/);
  await assert.rejects(access(join(root,'dist')),e=>e.code==='ENOENT');
  await writeFile(lock,original);
  const passed=run();assert.equal(passed.status,0,passed.stderr);
  const receipt=JSON.parse(await readFile(join(root,'dist','runtime-build-receipt.json'),'utf8'));
  assert.equal(receipt.buildNode,process.versions.node);assert.equal(receipt.providerAdmission,'NOT_ATTESTED');
  assert.equal(await readFile(join(root,'dist','.onreza','manifest.json'),'utf8'),'{"version":2}');
 }finally{await rm(root,{recursive:true,force:true});}
});
