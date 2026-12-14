import test from 'node:test';
import assert from 'node:assert/strict';
import {createOnrezaManualControl,onrezaHistoricalCancelled,onrezaHistoricalUnreferenced} from '../coordinator/onreza-manual.mjs';
import {target,diagnose,approvedPath} from '../../../scripts/alchemist/p22-preflight.mjs';
async function historicalCases(api){
 const uuid=n=>'00000000-0000-7000-8000-'+String(n).padStart(12,'0'),h='a'.repeat(32),sha='b'.repeat(40);
 const ok=(v,m='assertion')=>{if(!v)throw Error(m)};
 const eq=(a,b)=>ok(a===b,'expected '+b+' got '+a);
 const t=api.target,scope={projectId:t.projectId,environmentId:t.environmentId,serviceId:t.serviceId};
 function fixture(mode,opts={}){
  const active={id:t.previous.deploymentId,...scope,commitSha:t.previous.commitSha,status:'LIVE',isActive:true,isPreview:false};
  const history={id:uuid(11),...scope,commitSha:h,status:'CANCELLED',isActive:false,isPreview:false,...opts.row};
  const detail={...history,correlationId:null,...opts.detail};
  const sourceId=uuid(12),op=uuid(13),nextOp=uuid(14);
  const serving={environmentId:t.environmentId,desired:{generation:t.previous.generation,operationId:op,releaseId:t.previous.releaseId,phase:'LIVE',activeEverywhere:true},observed:{releaseId:t.previous.releaseId,deploymentId:active.id,known:true,members:opts.member?[{deploymentId:history.id}]:[]}};
  const releases={releases:[{releaseId:t.previous.releaseId,deploymentId:active.id,contentDigest:{algorithm:'SHA256',value:'c'.repeat(64)}},...(opts.retained?[{releaseId:uuid(15),deploymentId:history.id}]:[])],compositions:opts.composition?[{compositionId:uuid(16),components:[{serviceId:t.serviceId,deploymentId:history.id,runtimeReleaseId:uuid(17)}]}]:[],nextCursor:opts.cursor?{createdAt:'2026-01-01T00:00:00Z',releaseId:uuid(18)}:null,nextCompositionCursor:opts.compCursor?{createdAt:'2026-01-01T00:00:00Z',compositionId:uuid(19)}:null};
  if(opts.current)serving.observed.deploymentId=history.id;
  const profile={...scope,sourceId,branch:t.branch,sourceRef:t.branch,gitUrl:t.gitUrl,rootDirectory:'.',approvedCommitSha:t.p22Sha,recoveryDeploymentId:opts.pin?history.id:active.id,recoveryReleaseId:t.previous.releaseId,recoveryCommitSha:active.commitSha};
  const key='nrz_'+'A'.repeat(32),calls=[];let detailReads=0,releaseReads=0,servingReads=0;
  function response(path){
   calls.push(path);
   if(path.endsWith('/services'))return {services:[{serviceId:t.serviceId,sourceId,sourceType:'GIT',sourceRef:t.branch,gitUrl:t.gitUrl,rootDirectory:'.',deletionRequestedAt:null}]};
   if(path.endsWith('/serving')){servingReads++;return opts.generationChanged&&servingReads>1?{...serving,desired:{...serving.desired,generation:'99'}}:serving}
   if(path.endsWith('/releases?limit=100')){releaseReads++;return opts.releaseChanged&&releaseReads>1?{...releases,releases:[...releases.releases,{releaseId:uuid(20),deploymentId:history.id}]}:releases}
   if(path.endsWith('/releases'))return releases;
   if(path.includes('/deployments/project/')){const rows=opts.omitHistory?[active]:[active,history];return {total:opts.incomplete?rows.length+1:rows.length,deployments:opts.duplicate?[...rows,history]:rows}}
   if(path==='/v1/deployments/'+active.id)return opts.badLive?{...active,commitSha:h}:active;
   if(path==='/v1/deployments/'+history.id){detailReads++;return opts.detailChanged&&detailReads>1?{...detail,status:'LIVE',isActive:true}:detail}
   throw Error('fixture read unavailable');
  }
  async function run(){
   if(mode==='GAS7'){
    const c=api.createOnrezaManualControl({UrlFetchApp:{fetch(url,options){eq(options.method,'get');const value=response(url.slice('https://api.onreza.ru'.length));return {getResponseCode:()=>200,getContentText:()=>JSON.stringify(value)}}},profile,readCredential:()=>key,admitEffect:()=>{throw Error('mutation denied')},clock:()=>1});
    try{if(opts.badLive)c.inspectDelivery(active.id,active.commitSha);else c.assertDeliveryIdle({commitSha:t.p22Sha,expectedGeneration:t.previous.generation,operationId:nextOp,previousDeploymentId:opts.pin?history.id:active.id});return true}catch(e){return false}
   }
   const env={GAS7_ONREZA_READER_TOKEN:key,GAS7_MVP_DEPLOY_APPROVAL:JSON.stringify({provisioning:{plan:{profile:{provider:{recoveryDeploymentId:opts.pin?history.id:active.id}}}}}),GAS7_GATEWAY_APPROVAL:JSON.stringify({intent:{operationId:nextOp}})};
   const report=await api.diagnose({env,read:async(kind,path)=>response(path),hash:()=>'',googleRead:async()=>({})});
   ok(!JSON.stringify(report).includes(h),'opaque identifier leaked');
   return report.checks.reader_previous.state==='PASS';
  }
  return {run,calls,history,detail,serving,releases,op,nextOp};
 }
 const cases=[],test=(name,fn)=>cases.push({name,fn});
 const both=async(opts,want)=>{for(const mode of ['GAS7','CI']){const f=fixture(mode,opts);eq(await f.run(),want);if(want&&!opts.omitHistory&&opts.row?.commitSha!==sha){eq(f.calls.filter(x=>x==='/v1/deployments/'+f.history.id).length,2);eq(f.calls.filter(x=>x.endsWith('/releases?limit=100')).length,2)}returnSafe(f)}};
 function returnSafe(f){ok(f.calls.every(p=>!p.includes('/actions/')&&!p.endsWith('/set')))}
 test('verified inactive cancelled opaque history is ignored in both paths',()=>both({},true));
 test('ordinary SHA40 history retains prior behavior',()=>both({row:{commitSha:sha}},true));
 test('no anomaly retains prior inventory read path',async()=>{for(const mode of ['GAS7','CI']){const f=fixture(mode,{omitHistory:true});eq(await f.run(),true);eq(f.calls.filter(x=>x.endsWith('/releases?limit=100')).length,0)}});
 test('active, preview, pending, live, failed and unknown 32-hex never ignored',async()=>{for(const row of [{isActive:true},{isPreview:true},{status:'BUILDING'},{status:'LIVE'},{status:'FAILED'},{status:'UNKNOWN'}])await both({row},false)});
 test('invalid length, uppercase, non-hex and missing identifier rejected',async()=>{for(const commitSha of ['a'.repeat(31),'a'.repeat(33),'A'.repeat(32),'z'.repeat(32),null])await both({row:{commitSha}},false)});
 test('list/detail mismatch and foreign exact scope rejected',async()=>{for(const detail of [{id:uuid(99)},{commitSha:'e'.repeat(32)},{projectId:uuid(98)},{environmentId:uuid(97)},{serviceId:uuid(96)},{status:'LIVE'},{isActive:true},{isPreview:true},{correlationId:undefined}])await both({detail},false)});
 test('current member, retained release, composition and pinned references denied',async()=>{for(const opts of [{member:true},{retained:true},{composition:true},{pin:true},{current:true}])await both(opts,false)});
 test('current operation or approved operation correlation blocks history',async()=>{for(const correlationId of [uuid(13),uuid(14)])await both({detail:{correlationId}},false)});
 test('incomplete release or composition cursor denied',async()=>{await both({cursor:true},false);await both({compCursor:true},false)});
 test('detail/release change and changed serving generation denied',async()=>{for(const opts of [{detailChanged:true},{releaseChanged:true},{generationChanged:true}])await both(opts,false)});
 test('incomplete or duplicated inventory denied',async()=>{await both({incomplete:true},false);await both({duplicate:true},false)});
 test('existing pending SHA40 and exact live SHA40 pin checks unchanged',async()=>{await both({row:{commitSha:sha,status:'BUILDING'}},false);await both({omitHistory:true,badLive:true},false)});
 test('fixed read path only, arbitrary release query disallowed',()=>{ok(api.approvedPath('/v1/environments/'+t.environmentId+'/releases?limit=100'));ok(!api.approvedPath('/v1/environments/'+t.environmentId+'/releases?limit=101'));ok(!api.approvedPath('/v1/environments/'+uuid(99)+'/releases?limit=100'))});
 const out=[];for(const t of cases){try{await t.fn();out.push({name:t.name,pass:true})}catch(e){out.push({name:t.name,pass:false,error:e.message})}}return out;
}
test('GAS7 and CI historical inventory compatibility',async t=>{for(const r of await historicalCases({createOnrezaManualControl,onrezaHistoricalCancelled,onrezaHistoricalUnreferenced,target,diagnose,approvedPath}))await t.test(r.name,()=>assert.ok(r.pass,r.error))});
