import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {planVerifiedMovement} from '../research/capsule_plan_v2.mjs';

const master={uid:'owner-fixture',iid:'owner-device',roleVersion:1,installationGeneration:0,role:'OWNER'};
const client={uid:'reader-fixture',iid:'reader-device',roleVersion:1,installationGeneration:0,role:'CLIENT'};
const domain='public:licensed-test';
const track=(contentId,bytes)=>{
 const data=Buffer.from(bytes);
 return {contentId,revisionId:'r1',mime:'audio/wav',byteLength:data.length,
  sha256:createHash('sha256').update(data).digest('hex')};
};
const shared='identical PCM byte fixture';
const a=track('a-track',shared),b=track('b-alias',shared),additional=track('b-extra','second track');
const programs={A:[a],B:[b,additional],C:[track('c-track','third track')],D:[track('d-track','fourth track')]};
const storeKey=(domain,sha256,byteLength)=>JSON.stringify([domain,sha256,byteLength]);

test('X/Y reuse identical A/B media for MASTER upload and CLIENT download without a ZIP',async ()=>{
 const objects=new Map(),verifiedCache=new Map(),writes=[],reads=[];
 const common={domain,authorize:()=>true,lookup:(...args)=>objects.get(storeKey(...args))};
 for (const course of ['ABC','AD']) {
  for (const step of course) {
   const closure=programs[step];
   const up=await planVerifiedMovement({...common,principal:master,direction:'upload',closure});
   if (step==='B') assert.deepEqual(up.reuse.map(f=>f.sha256),[a.sha256]);
   for (const file of up.transfer) {
    writes.push(file.sha256);
    objects.set(storeKey(domain,file.sha256,file.byteLength),
     {...file,domain,state:'committed',verified:true});
   }
   const down=await planVerifiedMovement({...common,principal:client,direction:'download',
    closure,present:[...verifiedCache.values()]});
   assert.equal(down.wait.length,0);
   if (step==='B') {
    assert.equal(down.reuse[0].references[0].contentId,b.contentId);
    assert.deepEqual(down.transfer.map(f=>f.sha256),[additional.sha256]);
   }
   for (const file of down.transfer) {
    reads.push(file.sha256);
    verifiedCache.set(file.sha256,{sha256:file.sha256,byteLength:file.byteLength});
   }
  }
 }
 assert.equal(writes.filter(hash=>hash===a.sha256).length,1);
 assert.equal(reads.filter(hash=>hash===a.sha256).length,1);
 assert.equal(objects.size,4);
 assert.equal(verifiedCache.size,4);
 verifiedCache.delete(a.sha256);
 const loss=await planVerifiedMovement({...common,principal:client,direction:'download',
  closure:programs.B,present:[...verifiedCache.values()]});
 assert.deepEqual(loss.transfer.map(f=>f.sha256),[a.sha256]);
 assert.deepEqual(loss.reuse.map(f=>f.sha256),[additional.sha256]);
});

test('prototype checks whole logical ACL before hash lookup and waits for an in-flight authorized upload',async ()=>{
 let lookups=0;
 const partial={...a,domain,state:'uploading',verified:false};
 const fixture={domain,principal:master,direction:'upload',closure:[a,b],
  authorize:()=>true,lookup:()=>{lookups++;return partial;}};
 const pending=await planVerifiedMovement(fixture);
 assert.equal(pending.transferBytes,0);
 assert.equal(pending.wait[0].references.length,2);
 assert.equal(lookups,1);
 lookups=0;
 await assert.rejects(planVerifiedMovement({...fixture,principal:client,direction:'download',
  present:[a],authorize:({file})=>file.contentId!==b.contentId}),{code:'PLAN_FILE_DENIED'});
 assert.equal(lookups,0);
 await assert.rejects(planVerifiedMovement({...fixture,lookup:()=>({...partial,domain:'foreign:domain'})}),
  {code:'PLAN_STORAGE_BINDING_CHANGED'});
 await assert.rejects(planVerifiedMovement({...fixture,principal:client,direction:'download',present:[a]}),
  {code:'PLAN_FILE_NOT_COMMITTED'});
 const wrongLength=await planVerifiedMovement({...fixture,principal:client,direction:'download',
  lookup:()=>({...partial,state:'committed',verified:true}),present:[{sha256:a.sha256,byteLength:a.byteLength+1}]});
 assert.equal(wrongLength.transferBytes,a.byteLength);
 assert.equal(wrongLength.reuse.length,0);
 const privatePlan=await planVerifiedMovement({...fixture,domain:'separate:authorized',lookup:()=>null});
 assert.equal(privatePlan.transferBytes,a.byteLength);
 await assert.rejects(planVerifiedMovement({...fixture,lookup:()=>({...partial,state:'committed'})}),
  {code:'PLAN_STORAGE_UNVERIFIED'});
 const nextGeneration=await planVerifiedMovement({...fixture,principal:{...master,installationGeneration:1}});
 assert.notEqual(pending.planHash,nextGeneration.planHash);
});
