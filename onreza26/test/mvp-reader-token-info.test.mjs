import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyReaderTokenInfo} from '../research/iam/mvp_host_bindings.mjs';
const subject='123456789012345678901';
const scope='https://www.googleapis.com/auth/documents.readonly';
const valid={aud:subject,azp:subject,scopes:[scope]};
test('reader accepts nondelegated service account without optional identifiers',()=>{
 assert.doesNotThrow(()=>verifyReaderTokenInfo(valid,subject));
 assert.doesNotThrow(()=>verifyReaderTokenInfo({...valid,sub:subject,user_id:subject},subject));
});
test('reader rejects absent or conflicting identities',()=>{
 for(const info of [null,{...valid,aud:undefined},{...valid,azp:undefined},{...valid,aud:'other'},{...valid,azp:'other'},{...valid,sub:'other'},{...valid,user_id:'other'},{...valid,sub:subject,user_id:'other'},{...valid,sub:null},{...valid,user_id:123}])
  assert.throws(()=>verifyReaderTokenInfo(info,subject),/IAM_MVP_READER_SCOPE_DENIED/);
});
test('reader rejects any scope other than exactly documents.readonly',()=>{
 for(const scopes of [undefined,[],scope,['https://www.googleapis.com/auth/documents'],[scope,scope],[scope,'https://www.googleapis.com/auth/drive']])
  assert.throws(()=>verifyReaderTokenInfo({...valid,scopes},subject),/IAM_MVP_READER_SCOPE_DENIED/);
});
