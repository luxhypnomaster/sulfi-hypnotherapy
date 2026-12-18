import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,verify,createHash} from 'node:crypto';
import {StepUpRepository,deviceProofAllowed,deviceProofBytes,stepUpProofBytes} from '../research/iam/stepup_repository.mjs';
const action={operation:'P22_PROTECTED',path:'/_iam/r1/p22/catalog/publish-committed',requestHash:'a'.repeat(64)};
const ch={environment:'test',audience:'test',challengeId:Buffer.alloc(32,1).toString('base64url'),nonce:Buffer.alloc(32,2).toString('base64url'),sid:'sid',uid:'uid',iid:'iid',actionHash:'a'.repeat(64),createdAt:100,expiresAt:280};
test('explicit business allowlist excludes critical and unknown actions',()=>{
 assert.equal(deviceProofAllowed(action),true);
 for(const path of ['admin/release-prepare','admin/iam-role','unknown'])assert.equal(deviceProofAllowed({...action,path:'/_iam/r1/p22/'+path}),false);
 assert.equal(deviceProofAllowed({...action,operation:'STAFF_ADMIT'}),false);
 assert.equal(deviceProofAllowed({...action,extra:true}),false);
});
test('device signature is bound to action, session, identity, installation and nonce',()=>{
 const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const sig=sign('sha256',deviceProofBytes(ch),privateKey);
 assert.equal(verify('sha256',deviceProofBytes(ch),publicKey,sig),true);
 for(const patch of [{actionHash:'b'.repeat(64)},{sid:'other'},{uid:'other'},{iid:'other'},{nonce:Buffer.alloc(32,3).toString('base64url')}])
 assert.equal(verify('sha256',deviceProofBytes({...ch,...patch}),publicKey,sig),false);
 assert.equal(verify('sha256',deviceProofBytes(ch),generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey,sig),false);
 assert.equal(verify('sha256',stepUpProofBytes(ch,'a.b.c'),publicKey,sig),false);
});

test('repository consumes proof once and rechecks revocation at effect time',async()=>{
 const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const spki=publicKey.export({type:'spki',format:'der'});
 let row=null,revoked=false,googleCalls=0;
 const claims={sid:'sid',sub:'uid',iid:'iid',rv:1};
 // SQL adapter fixture: real repository, signatures and consumption closure;
 // database predicates are simulated here, not a PostgreSQL integration test.
 const db={async query(sql,args){
  if(sql.includes('JOIN p22_stage26.iam_access_bindings'))return {rows:revoked?[]:[{product:'MASTER'}]};
  if(sql.includes('SELECT expires_at FROM'))return {rows:[{expires_at:1000}]};
  if(sql.includes('SELECT * FROM')&&sql.includes('iam_stepup_challenges'))return {rows:row?[row]:[]};
  if(sql.includes('INSERT INTO p22_stage26.iam_stepup_challenges')){
   const [challenge_id,sid,action_hash,nonce,environment,audience,created_at,expires_at]=args;
   row={challenge_id,sid,action_hash,nonce,environment,audience,created_at,expires_at,consumed_at:null};return {rows:[]};
  }
  if(sql.includes('SELECT i.public_key_spki'))return {rows:[{public_key_spki:spki,key_fingerprint:createHash('sha256').update(spki).digest('hex'),subject:'fixture',issuer:'https://accounts.google.com'}]};
  if(sql.includes('UPDATE p22_stage26.iam_stepup_challenges')){
   if(row.consumed_at!==null)return {rows:[]};
   row.consumed_at=args[1];return {rows:[{challenge_id:row.challenge_id}]};
  }
  throw Error('unexpected SQL '+sql);
 }};
 const repository={transaction:fn=>fn(db)};
 const service=new StepUpRepository(repository,{environment:'test',audience:'test',googleAudience:'fixture',verifyGoogle:async()=>{googleCalls++;throw Error('Google not allowed');},admitAttempt:async()=>true,clock:()=>100});
 const make=async()=>{const challenge=await service.issue(claims,action);return {challengeId:challenge.challengeId,signature:sign('sha256',deviceProofBytes(challenge),privateKey).toString('base64url')};};
 const proof=await make(),consume=await service.prepare(claims,action,proof);
 revoked=true;
 await assert.rejects(consume(db,claims,action),{code:'SESSION_REVOKED'});
 revoked=false;
 assert.equal(await consume(db,claims,action),true);
 await assert.rejects(consume(db,claims,action),{code:'IAM_STEP_UP_REQUIRED'});
 await assert.rejects(service.prepare(claims,action,proof),{code:'IAM_STEP_UP_REQUIRED'});
 assert.equal(googleCalls,0);
});
