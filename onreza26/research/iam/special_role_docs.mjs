import {verifyRoleRecord} from './special_role_register.mjs';

// Fixed private native Docs document (Drive object). Inject authenticated
// transport and custody checks; no credentials, ACL writes or creation here.
// requiredRevisionId is provider CAS, not an independent monotonic floor.
const fail=code=>{throw Error(code)};
const max=262144;
export function createRoleDocsStore({documentId,scope,epoch,publicKey,getDocument,batchUpdate,verifyPrivateScope}){
 if(typeof documentId!=='string'||!/^[A-Za-z0-9_-]{1,180}$/.test(documentId)||
  [getDocument,batchUpdate,verifyPrivateScope].some(f=>typeof f!=='function'))fail('REGISTER_DOC_CONFIG');
 const cfg={scope,epoch,publicKey};
 async function read(){
  if(await verifyPrivateScope(documentId)!==true)fail('REGISTER_DOC_SCOPE');
  const d=await getDocument(documentId);
  if(d?.documentId!==documentId||typeof d.revisionId!=='string'||!d.revisionId||
   d.revisionId.length>256||!Array.isArray(d.body?.content)||d.tabs?.length)fail('REGISTER_DOC_READ');
  // A fixed single plain-text paragraph; allow initial sectionBreak only.
  const content=d.body.content.filter((e,i)=>!(i===0&&e.sectionBreak));
  if(content.length!==1||!Array.isArray(content[0].paragraph?.elements))fail('REGISTER_DOC_LAYOUT');
  const parts=content[0].paragraph.elements;
  if(!parts.length||parts.some(e=>typeof e.textRun?.content!=='string'))fail('REGISTER_DOC_LAYOUT');
  const raw=parts.map(e=>e.textRun.content).join('');
  if(!raw.endsWith('\n')||raw.slice(0,-1).includes('\n')||Buffer.byteLength(raw,'utf8')>max||
   content[0].startIndex!==1||content[0].endIndex!==1+raw.length)fail('REGISTER_DOC_LAYOUT');
  let envelope;try{envelope=JSON.parse(raw.slice(0,-1))}catch{fail('REGISTER_DOC_JSON')}
  const v=verifyRoleRecord(envelope,cfg);
  return {revisionId:d.revisionId,envelope:{record:v.record,signature:v.signature},digest:v.digest,raw};
 }
 async function cas(expectedRevision,expectedDigest,envelope){
  const old=await read();
  if(old.revisionId!==expectedRevision||old.digest!==expectedDigest)fail('REGISTER_DOC_CONFLICT');
  const next=verifyRoleRecord(envelope,cfg);
  if(next.record.previous!==old.digest||BigInt(next.record.sequence)!==BigInt(old.envelope.record.sequence)+1n)fail('REGISTER_DOC_SUCCESSOR');
  const value=JSON.stringify({record:next.record,signature:next.signature});
  if(Buffer.byteLength(value,'utf8')>max)fail('REGISTER_DOC_SIZE');
  // Replace only the sole JSON paragraph, retaining the final newline.
  const requests=[{deleteContentRange:{range:{startIndex:1,endIndex:old.raw.length}}},
   {insertText:{location:{index:1},text:value}}];
  const ack=await batchUpdate(documentId,{writeControl:{requiredRevisionId:expectedRevision},requests});
  if(ack?.documentId!==documentId)fail('REGISTER_DOC_ACK_UNKNOWN');
  const after=await read();
  if(after.digest!==next.digest)fail('REGISTER_DOC_READBACK_UNKNOWN');
  return true;
 }
 return {read,cas};
}
