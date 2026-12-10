import {createDriveAccessToken} from '../../adapters/drive_oauth.mjs';
const fail=code=>{throw Object.assign(Error(code),{code,status:503});};
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(v);
const keys=(v,n)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===n.length&&n.every(k=>Object.hasOwn(v,k));
const folderType='application/vnd.google-apps.folder',docType='application/vnd.google-apps.document';
const metaFields='id,mimeType,parents,trashed,shared,ownedByMe,driveId,capabilities(canEdit),permissions(id,type,role,allowFileDiscovery)';

// Only fixed pre-authorized Docs/Drive objects; this is a transport for
// createRoleDocsStore, not proof of freshness or anti-rollback. Credentials
// must be separately scoped and provisioned outside this module.
export function createRoleDocsTransport({documentId,folderId,ownerPermissionId,oauth,accessToken,request=fetch}){
 if(![documentId,folderId,ownerPermissionId].every(id)||documentId===folderId||
  (oauth!==undefined&&accessToken!==undefined)||typeof request!=='function')fail('REGISTER_DOC_TRANSPORT_CONFIG');
 const token=oauth===undefined?accessToken:createDriveAccessToken(oauth);
 if(typeof token!=='function')fail('REGISTER_DOC_TRANSPORT_CONFIG');
 async function send(url,{method='GET',body}={}){
  let bearer;
  try{bearer=await token();}catch{fail('REGISTER_DOC_AUTH');}
  if(typeof bearer!=='string'||!/^[A-Za-z0-9_.-]{20,4096}$/.test(bearer))fail('REGISTER_DOC_AUTH');
  let res;
  try{
   res=await request(url,{method,headers:{Authorization:'Bearer '+bearer,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'manual',signal:AbortSignal.timeout(20000)});
  }catch{fail('REGISTER_DOC_NETWORK');}
  if(res?.status===409||res?.status===412)fail('REGISTER_DOC_CONFLICT');
  if(res?.status!==200)fail('REGISTER_DOC_PROVIDER_REJECTED');
  try{
   const chunks=[];let total=0;
   for await(const part of res.body??[]){total+=part.byteLength;if(total>1024*1024)fail('REGISTER_DOC_RESPONSE_LIMIT');chunks.push(Buffer.from(part));}
   return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }catch{fail('REGISTER_DOC_RESPONSE_INVALID');}
 }
 async function metadata(value){
  const u=new URL('https://www.googleapis.com/drive/v3/files/'+value);u.searchParams.set('fields',metaFields);
  return send(u);
 }
 function privateOwned(row,expected,mime){
  const ps=row?.permissions;
  if(row?.id!==expected||row.mimeType!==mime||row.trashed!==false||row.shared!==false||
   row.ownedByMe!==true||row.driveId!==undefined||row.capabilities?.canEdit!==true||
   !Array.isArray(ps)||ps.length!==1||ps[0]?.id!==ownerPermissionId||ps[0].type!=='user'||ps[0].role!=='owner'||
   ps[0].allowFileDiscovery===true)fail('REGISTER_DOC_SCOPE');
 }
 function exactId(value){if(value!==documentId)fail('REGISTER_DOC_TARGET');}
 async function verifyPrivateScope(value){
  exactId(value);
  privateOwned(await metadata(folderId),folderId,folderType);
  const doc=await metadata(documentId);privateOwned(doc,documentId,docType);
  if(!Array.isArray(doc.parents)||doc.parents.length!==1||doc.parents[0]!==folderId)fail('REGISTER_DOC_SCOPE');
  return true;
 }
 const endpoint='https://docs.googleapis.com/v1/documents/'+documentId;
 async function getDocument(value){exactId(value);return send(new URL(endpoint));}
 async function batchUpdate(value,body){
  exactId(value);
  // Only the existing single-paragraph exact CAS replacement, not a general
  // document editing capability. No targetRevisionId or permission changes.
  if(!keys(body,['writeControl','requests'])||!keys(body.writeControl,['requiredRevisionId'])||
   typeof body.writeControl.requiredRevisionId!=='string'||!body.writeControl.requiredRevisionId||
   body.writeControl.requiredRevisionId.length>256||!Array.isArray(body.requests)||body.requests.length!==2)fail('REGISTER_DOC_WRITE_SHAPE');
  const [del,ins]=body.requests;
  const range=del?.deleteContentRange?.range,location=ins?.insertText?.location,text=ins?.insertText?.text;
  if(!keys(del,['deleteContentRange'])||!keys(del.deleteContentRange,['range'])||!keys(range,['startIndex','endIndex'])||
   range.startIndex!==1||!Number.isSafeInteger(range.endIndex)||range.endIndex<=1||range.endIndex>262145||
   !keys(ins,['insertText'])||!keys(ins.insertText,['location','text'])||!keys(location,['index'])||location.index!==1||
   typeof text!=='string'||text.includes('\n')||Buffer.byteLength(text,'utf8')>262144)fail('REGISTER_DOC_WRITE_SHAPE');
  await verifyPrivateScope(value);
  return send(new URL(endpoint+':batchUpdate'),{method:'POST',body});
 }
 return Object.freeze({documentId,verifyPrivateScope,getDocument,batchUpdate});
}
