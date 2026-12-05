import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {buildPassive} from './build-dormant.mjs';
test('passive-only entry denies without independent bindings and never exposes tick over HTTP',()=>{
 const b=buildPassive('a'.repeat(40));assert.equal(b.profile,'gas7-passive-candidate-v1');
 const source=b.files.filter(x=>x.type==='SERVER_JS').map(x=>x.source).join('\n');
 assert.equal(source.includes('function runCoordinatorTick('),false);
 const ctx=vm.createContext({ContentService:{MimeType:{JSON:'json'},createTextOutput:s=>({setMimeType:()=>JSON.parse(s)})}});
 vm.runInContext(source,ctx);
 const req=op=>({postData:{type:'application/json',contents:JSON.stringify({version:1,operation:op,credential:'test',parameters:{targetRef:'staging'}})}});
 assert.equal(ctx.doPost(req('gas7.status')).status,503);
 assert.equal(ctx.doPost(req('gas7.tick')).status,403);
 assert.equal(ctx.gas7ScheduledTick({}).ok,false);
 assert.equal(ctx.doGet({parameter:{op:'health'}}).operational,false);
});
