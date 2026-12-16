import test from 'node:test';
import assert from 'node:assert/strict';
import {createDirectAuthority,checkDirectHead} from '../research/iam/direct_authority.mjs';
const owner={uid:'owner-uid',issuer:'https://accounts.google.com',subject:'owner',role:'OWNER',roleVersion:1,canManageSubordinateRoles:false,blocked:false,userGeneration:'1'};
const head={scope:'s',epoch:'e',sequence:1,digest:'a'.repeat(64),operationId:'genesis'};
const binding={issuer:owner.issuer,subject:owner.subject,uid:owner.uid,product:'MASTER',scope:'client:public',iid:'new-device',keyFingerprint:'b'.repeat(64),keyVersion:'1',role:'OWNER',accountRole:'OWNER',roleVersion:1,accountCanManageSubordinateRoles:false,canManageSubordinateRoles:false,userGeneration:'1',installationGeneration:'1',trustRevision:'1'};
function fixture(accounts=[owner],installations=[],links=[]){
 let reads=0,accepted=0;
 const authority=createDirectAuthority({ownerSubject:'owner',reader:{readCurrent:async()=>{reads++;return {head,record:{previous:'0'.repeat(64),authority:{accounts,installations,links}}}}},acceptHead:async()=>{accepted++;}});
 return {authority,counts:()=>[reads,accepted]};
}
test('DIRECT uses actual OWNER and local device proof without GAS7',async()=>{
 const {authority,counts}=fixture();
 await authority.withCurrent({},async()=>{
  assert.equal(authority.assertGrant(binding),true);
  assert.deepEqual(authority.authorizeLocalEnrollment({...binding,uid:undefined,existingUid:null}),owner);
  assert.equal(authority.assertGrant({...binding,product:'CLIENT',role:'OWNER'}),false);
  assert.equal(authority.assertGrant({...binding,uid:'wrong'}),false);
 });
 assert.deepEqual(counts(),[1,1]);
 assert.equal(authority.assertGrant(binding),false);
});
test('public registration never produces synthetic privileged authority',async()=>{
 const {authority}=fixture();
 const b={...binding,uid:'new-user',subject:'public',role:'CLIENT',accountRole:'CLIENT'};
 await authority.withCurrent({},async()=>{
  assert.equal(authority.authorizeLocalEnrollment({...b,uid:undefined,existingUid:null}),null);
  assert.equal(authority.assertGrant(b),true);
  assert.equal(authority.assertGrant({...b,role:'ADMIN',accountRole:'ADMIN'}),false);
 });
});
test('blocked registry identity or device is denied',async()=>{
 const f=fixture([{...owner,blocked:true}]);
 await assert.rejects(f.authority.withCurrent({},async()=>assert.fail('blocked owner')),/IAM_EXTERNAL_GRANT_DENIED/);
 const g=fixture([owner],[{iid:binding.iid,blocked:true,keyFingerprint:binding.keyFingerprint}]);
 await g.authority.withCurrent({},async()=>assert.equal(g.authority.assertGrant(binding),false));
});
test('registry floor denies rollback, gaps and same-version replacement',()=>{
 assert.equal(checkDirectHead(head,{...head},''),false);
 assert.equal(checkDirectHead(Object.fromEntries(Object.entries(head).reverse()),head,''),false);
 assert.equal(checkDirectHead(head,{...head,sequence:2,digest:'c'.repeat(64)},head.digest),true);
 for(const n of [{...head,digest:'c'.repeat(64)},{...head,sequence:0},{...head,sequence:3},{...head,scope:'other'}])
  assert.throws(()=>checkDirectHead(head,n,head.digest),/IAM_DIRECT_REGISTRY_CONFLICT/);
});
test('outage closes actual access, never supplies fallback rights',async()=>{
 const a=createDirectAuthority({ownerSubject:'owner',reader:{readCurrent:async()=>{throw Error('DOCS_OFFLINE');}},acceptHead:async()=>assert.fail('no head')});
 await assert.rejects(a.withCurrent({},async()=>assert.fail('no access')),/DOCS_OFFLINE/);
});
test('requests use serialized fresh authority, not a stale concurrent grant',async()=>{
 const {authority,counts}=fixture();
 let release;const wait=new Promise(r=>{release=r});let entered=false;
 const a=authority.withCurrent({},async()=>{entered=true;await wait;assert.equal(authority.assertGrant(binding),true);});
 while(!entered)await Promise.resolve();
 const b=authority.withCurrent({},async()=>assert.deepEqual(counts(),[2,2]));
 assert.deepEqual(counts(),[1,1]);release();await Promise.all([a,b]);
});
