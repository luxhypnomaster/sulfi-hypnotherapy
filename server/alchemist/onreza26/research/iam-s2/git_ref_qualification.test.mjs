// LOCAL ONLY. Disposable bare Git, no GitLab/network/credentials.
// Git ref CAS is necessary but not sufficient for S2-JOINT-V2.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
const REF='refs/heads/s2-lab';
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'s2-ref-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const remote=join(dir,'remote.git'),a=join(dir,'a'),b=join(dir,'b');
 const git=(cwd,...args)=>execFileSync('git',['-C',cwd,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const shell=(...args)=>execFileSync('git',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 shell('init','--bare','--initial-branch=s2-lab',remote);
 git(remote,'config','receive.denyNonFastForwards','true');
 git(remote,'config','receive.denyDeletes','true');
 shell('clone',remote,a);
 for(const [k,v] of [['user.name','S2 fixture'],['user.email','fixture@example.invalid']])git(a,'config',k,v);
 const put=(cwd,state,label)=>{
  for(const name of Object.keys(state))writeFileSync(join(cwd,name+'.json'),JSON.stringify(state[name])+'\n');
  git(cwd,'add','--all');git(cwd,'commit','-m',label);
  return git(cwd,'rev-parse','HEAD');
 };
 const initial={authority:{sequence:1,revision:'r1',retired:[]},security:{floor:1,used:[],permits:[],fence:0,domainHeld:false},business:{revision:0,ack:null,final:null},receipts:{}};
 const first=put(a,initial,'fixture genesis only');
 git(a,'push','origin','HEAD:'+REF);
 shell('clone',remote,b);
 for(const [k,v] of [['user.name','S2 fixture'],['user.email','fixture@example.invalid']])git(b,'config',k,v);
 const read=()=>{const sha=git(remote,'rev-parse',REF);return {sha,state:Object.fromEntries(Object.keys(initial).map(k=>[k,JSON.parse(git(remote,'show',sha+':'+k+'.json'))]))};};
 const push=(cwd,sha)=>git(cwd,'push','origin',sha+':'+REF);
 const fetch=(cwd)=>{git(cwd,'fetch','origin','s2-lab');git(cwd,'reset','--hard','FETCH_HEAD');};
 return {a,b,remote,git,put,push,fetch,read,initial,first};
}
test('local ref CAS: revoke vs stale admission siblings, no torn state tree',t=>{
 const f=fixture(t),revoked=structuredClone(f.initial),admit=structuredClone(f.initial);
 revoked.authority={sequence:2,revision:'r2',retired:['fixture-key']};revoked.security.floor=2;
 admit.security={...admit.security,used:['challenge-1'],permits:['permit-1'],fence:1,domainHeld:true};
 admit.business={revision:1,ack:'ack-1',final:null};admit.receipts={'ack-1':{revision:1}};
 const r=f.put(f.a,revoked,'revoke'),s=f.put(f.b,admit,'admit against r1');
 f.push(f.a,r);assert.throws(()=>f.push(f.b,s));
 assert.deepEqual(f.read(),{sha:r,state:revoked});
 f.fetch(f.b);assert.equal(f.git(f.b,'rev-parse','HEAD'),r);
});
test('local ref CAS: STATUS metadata competes with a business commit even at same business revision',t=>{
 const f=fixture(t),status=structuredClone(f.initial),other=structuredClone(f.initial);
 status.security.used.push('read-challenge');status.receipts.status1={kind:'NOT_FOUND_UNPROVEN'};
 other.security.used.push('other-challenge');other.security.fence=1;other.business={revision:1,ack:'ack-1',final:null};other.receipts.ack1={revision:1};
 const r=f.put(f.a,status,'status snapshot'),s=f.put(f.b,other,'stale metadata base');
 f.push(f.a,r);assert.throws(()=>f.push(f.b,s));
 const read=f.read();assert.equal(read.state.business.revision,0);assert.deepEqual(read.state.receipts.status1,{kind:'NOT_FOUND_UNPROVEN'});assert.deepEqual(read.state.security.used,['read-challenge']);
});
test('local ref CAS: lost response can reconcile exact persisted receipt without another write',t=>{
 const f=fixture(t),next=structuredClone(f.initial);
 next.business={revision:1,ack:'ack-1',final:null};next.security={...next.security,fence:1,domainHeld:true,used:['challenge-1'],permits:['permit-1']};next.receipts.ack1={revision:1,request:'fixture-request'};
 const s=f.put(f.a,next,'commit exact receipt');f.push(f.a,s);
 // Discard caller knowledge. Read only; never retry the original operation.
 f.fetch(f.b);const read=f.read();assert.equal(read.sha,s);assert.deepEqual(read.state.receipts.ack1,{revision:1,request:'fixture-request'});
 assert.equal(f.git(f.remote,'rev-list','--count',REF),'2');
});
test('local Git limitations: force/delete denied by local config, forward invalid state accepted',t=>{
 const f=fixture(t),next=structuredClone(f.initial);
 next.authority.sequence=2;next.security.floor=2;
 const s=f.put(f.a,next,'advance'),old=f.first;f.push(f.a,s);
 assert.throws(()=>f.git(f.a,'push','--force','origin',old+':'+REF));
 assert.throws(()=>f.git(f.a,'push','origin',':'+REF));
 // A valid Git descendant is NOT a valid authority transition.
 const bad=f.put(f.a,f.initial,'invalid application rollback in forward commit');f.push(f.a,bad);
 assert.equal(f.read().state.authority.sequence,1);
 // Independent witness/floor would deny this; Git alone cannot.
 assert.ok(f.read().state.authority.sequence<next.security.floor);
});
