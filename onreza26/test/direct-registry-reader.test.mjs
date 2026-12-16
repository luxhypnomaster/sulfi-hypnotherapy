import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createGas7AuthorityReader} from '../research/iam/gas7_authority_reader.mjs';
import {createGas7R1Bindings} from '../research/iam/gas7_r1_bindings.mjs';
const owner={uid:'owner-uid',issuer:'https://accounts.google.com',subject:'owner',role:'OWNER',roleVersion:1,canManageSubordinateRoles:false,blocked:false,userGeneration:'1'};
const record={version:1,state:'ACTIVE',scope:'s',epoch:'e',sequence:1,previous:'0'.repeat(64),operationId:'genesis',authority:{schemaVersion:1,securityRevision:'0',accounts:[owner],installations:[],links:[]}};
function doc(raw){return {documentId:'doc',body:{content:[{startIndex:1,endIndex:raw.length+1,paragraph:{elements:[{textRun:{content:raw}}]}}]}};}
test('direct current reads exact canonical Docs and rejects malformed, wrong scope and noncanonical record',async t=>{
 let raw=JSON.stringify(record)+'\n';let calls=0;
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  calls++;assert.equal(url,'https://docs.googleapis.com/v1/documents/doc');assert.equal(options.method,'GET');assert.equal(options.headers.Authorization,'Bearer fixture');
  return new Response(JSON.stringify(doc(raw)),{status:200});
 });
 const reader=createGas7AuthorityReader({documentId:'doc',scope:'s',epoch:'e',readAccessToken:async()=>'fixture',...createGas7R1Bindings('owner'),direct:true});
 const v=await reader.readCurrent();
 assert.deepEqual(v.record,record);assert.equal(v.head.digest,createHash('sha256').update(raw.slice(0,-1)).digest('hex'));
 assert.equal(calls,1);
 for(const bad of [{...record,scope:'wrong'},{...record,sequence:0},{...record,previous:'a'.repeat(64)},{...record,authority:{...record.authority,accounts:[{...owner,subject:'impostor'}]}}]){
  raw=JSON.stringify(bad)+'\n';await assert.rejects(reader.readCurrent());
 }
 raw=JSON.stringify(record,null,1)+'\n';await assert.rejects(reader.readCurrent());
});
