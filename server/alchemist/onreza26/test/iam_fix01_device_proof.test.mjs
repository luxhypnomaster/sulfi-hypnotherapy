import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,verify} from 'node:crypto';
import {deviceProofAllowed,deviceProofBytes,stepUpProofBytes} from '../research/iam/stepup_repository.mjs';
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
