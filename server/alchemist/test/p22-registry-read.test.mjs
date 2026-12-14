import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readGatewayRegistry} from '../../../scripts/alchemist/p22-registry-read.mjs';

const record={version:1,state:'ACTIVE',scope:'fixture-scope',epoch:'fixture-epoch',sequence:1,previous:'0'.repeat(64),operationId:'fixture-operation',authority:{label:'Проверка',literal:'\\n'}};
const canonical=JSON.stringify(record),expected=createHash('sha256').update(canonical,'utf8').digest('hex');
function doc(raw=canonical+'\n',{section=true,fragment=false}={}){
 const parts=fragment?[raw.slice(0,40),raw.slice(40,-1),raw.slice(-1)]:[raw];
 return {documentId:'1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4',revisionId:'fixture-rev',body:{content:[...(section?[{sectionBreak:{}}]:[]),{startIndex:1,endIndex:1+raw.length,paragraph:{elements:parts.map(content=>({textRun:{content}}))}}]}};
}
test('real LF removed exactly once; same UTF-8 digest as GAS7',()=>assert.deepEqual(readGatewayRegistry(doc()),{record,digest:expected}));
test('fragmented textRuns including separate terminal LF',()=>assert.deepEqual(readGatewayRegistry(doc(canonical+'\n',{fragment:true})),{record,digest:expected}));
test('optional leading sectionBreak',()=>assert.deepEqual(readGatewayRegistry(doc(canonical+'\n',{section:false})),{record,digest:expected}));
test('literal backslash-n, absent LF, multiline and CRLF rejected',()=>{for(const raw of [canonical+'\\n',canonical,canonical+'\n\n',canonical.slice(0,1)+'\n'+canonical.slice(1)+'\n',canonical+'\r\n'])assert.throws(()=>readGatewayRegistry(doc(raw)),/^Error: GATEWAY_REGISTRY_LAYOUT$/)});
test('malformed structure, identity, indexes, noncanonical JSON denied',()=>{const a=doc();a.body.content[1].endIndex++;const b=doc();b.body.content[1].paragraph.elements.push({inlineObjectElement:{}});const c=doc();c.body.content.push(c.body.content[1]);for(const x of [a,b,c,{...doc(),documentId:'foreign'},{...doc(),revisionId:''},{...doc(),tabs:[{}]},doc(' '+canonical+'\n'),doc('{"invalid":\n')])assert.throws(()=>readGatewayRegistry(x),/^Error: GATEWAY_REGISTRY_LAYOUT$/)});
