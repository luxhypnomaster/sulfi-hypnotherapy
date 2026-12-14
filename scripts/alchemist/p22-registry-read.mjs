import {createHash} from 'node:crypto';

// Same one-paragraph framing and canonical UTF-8 bytes as GAS7 v12.
// Strip exactly the terminal Google Docs LF; never trim/re-serialize for hashing.
export function readGatewayRegistry(doc){
 const fail=()=>{throw Error('GATEWAY_REGISTRY_LAYOUT')};
 if(doc?.documentId!=='1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4'||typeof doc.revisionId!=='string'||!doc.revisionId||!Array.isArray(doc.body?.content)||doc.tabs?.length)fail();
 const rows=doc.body.content.filter((e,i)=>!(i===0&&e.sectionBreak));
 const parts=rows[0]?.paragraph?.elements;
 if(rows.length!==1||!Array.isArray(parts)||!parts.length||parts.some(e=>typeof e.textRun?.content!=='string'))fail();
 const raw=parts.map(e=>e.textRun.content).join('');
 if(!raw.endsWith('\n')||raw.slice(0,-1).includes('\n')||raw.length>131073||rows[0].startIndex!==1||rows[0].endIndex!==1+raw.length)fail();
 const canonical=raw.slice(0,-1);let record;
 try{record=JSON.parse(canonical)}catch{fail()}
 if(!record||typeof record!=='object'||Array.isArray(record)||JSON.stringify(record)!==canonical)fail();
 return {record,digest:createHash('sha256').update(canonical,'utf8').digest('hex')};
}
