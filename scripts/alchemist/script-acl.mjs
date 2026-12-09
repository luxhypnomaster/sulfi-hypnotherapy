import {createHash} from 'node:crypto';

// The access decision uses the complete permission list, not the Files.shared
// summary flag. This matches the existing runtime Drive.Permissions.list gate.
export function scriptAclDecision(file,permissions,pages,ownerEmail){
 const ownerOnly=file?.trashed!==true&&file?.owners?.length===1&&file.owners[0].emailAddress===ownerEmail&&permissions.length===1&&permissions[0].type==='user'&&permissions[0].role==='owner'&&permissions[0].emailAddress===ownerEmail;
 return {readable:true,completePermissions:true,permissionPages:pages,permissionCount:permissions.length,sharedSummaryFlag:file.shared===true,ownerOnly,privateVerified:ownerOnly};
}
async function readPermissionPages(client,base,fields,limit,prefix){
 let token,pages=0;const permissions=[],seen=new Set();
 do{if(++pages>limit)throw Error(prefix+'_PAGE_LIMIT');const result=(await client.request({url:base+'/permissions',params:{fields,pageSize:100,...(token?{pageToken:token}:{})}})).data;
  if(!Array.isArray(result?.permissions))throw Error(prefix+'_INCOMPLETE');permissions.push(...result.permissions);token=result.nextPageToken;
  if(token){if(typeof token!=='string'||seen.has(token))throw Error(prefix+'_CURSOR_LOOP');seen.add(token);}
 }while(token);
 return {permissions,pages};
}
export async function readScriptAcl(client,id,ownerEmail){
 const base='https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(id);
 const file=(await client.request({url:base,params:{fields:'shared,trashed,owners(emailAddress)'}})).data;
 const {permissions,pages}=await readPermissionPages(client,base,'permissions(type,role,emailAddress),nextPageToken',20,'SCRIPT_ACL');
 return scriptAclDecision(file,permissions,pages,ownerEmail);
}

// CI-only, exact staging registry. No user-supplied document, ACL principal,
// credential, network destination, or generic export. The caller must pass
// the existing verifiedDeployIdentity result from the trusted manual runner.
const registryId='1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4';
const registryParent='0ABrLaZRM6rT6Uk9PVA';
const readerEmail='alchemic-registry-reader@sulfi-p22-drive.iam.gserviceaccount.com';
const shortId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x)&&!['constructor','prototype','__proto__'].includes(x);
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const fail=code=>{throw Error(code);};

export async function resolveRegistryPlan(client,identity,plan){
 const p=plan?.profile,a=p?.authority;
 if(!exact(plan,['ownerUid','genesisOperationId','verificationRef','profile','providerRead','providerWrite'])||
    p?.mode!=='MVP_MANUAL'||!exact(a,['documentId','parentId','ownerPermissionId','readerPermissionId','scope','epoch','ownerSubject'])||
    a.documentId!==registryId||a.parentId!==registryParent||![a.scope,a.epoch,p.targetRef].every(shortId)||
    ![a.ownerPermissionId,a.readerPermissionId,a.ownerSubject,plan.verificationRef].every(x=>x===null||shortId(x)))
  fail('GAS7_REGISTRY_PLAN_INVALID');
 if(identity?.email_verified!==true||!shortId(identity.sub)||typeof identity.email!=='string'||!identity.email||
    !['accounts.google.com','https://accounts.google.com'].includes(identity.iss)||identity.email===readerEmail)
  fail('GAS7_REGISTRY_OWNER_UNVERIFIED');
 const base='https://www.googleapis.com/drive/v3/files/'+registryId;
 let file,permissions;
 try{
  file=(await client.request({url:base,params:{fields:'id,mimeType,parents,trashed,driveId,ownedByMe,owners(permissionId,emailAddress),capabilities(canEdit)'}})).data;
  ({permissions}=await readPermissionPages(client,base,'nextPageToken,permissions(id,type,role,emailAddress,deleted,pendingOwner,view)',4,'GAS7_REGISTRY_ACL'));
 }catch(e){
  const s=e?.response?.status;
  if(Number.isInteger(s)&&s>=400&&s<=599)fail('GAS7_REGISTRY_HTTP_'+s);
  if(['GAS7_REGISTRY_ACL_PAGE_LIMIT','GAS7_REGISTRY_ACL_INCOMPLETE','GAS7_REGISTRY_ACL_CURSOR_LOOP'].includes(e?.message))throw e;
  fail('GAS7_REGISTRY_READBACK_FAILED');
 }
 if(file?.id!==registryId||file.mimeType!=='application/vnd.google-apps.document'||file.trashed!==false||file.driveId||
    file.ownedByMe!==true||file.capabilities?.canEdit!==true||!Array.isArray(file.parents)||file.parents.length!==1||file.parents[0]!==registryParent||
    !Array.isArray(file.owners)||file.owners.length!==1||file.owners[0].emailAddress!==identity.email||!shortId(file.owners[0].permissionId))
  fail('GAS7_REGISTRY_SCOPE_DENIED');
 if(permissions.length!==2)fail('GAS7_REGISTRY_ACL_DENIED');
 const owner=permissions.find(q=>q?.role==='owner'),reader=permissions.find(q=>q?.role==='reader');
 if(!owner||!reader||permissions.some(q=>!q||!shortId(q.id)||q.type!=='user'||q.deleted===true||q.pendingOwner===true||q.view)||
    owner.emailAddress!==identity.email||owner.id!==file.owners[0].permissionId||reader.emailAddress!==readerEmail||owner.id===reader.id)
  fail('GAS7_REGISTRY_ACL_DENIED');
 // Stable evidence reference: computed only after actual verified readback.
 // It is not a credential and not an independent authorization. It is bound
 // to the exact registry, principals and approved target coordinates, not run
 // time, so an identical approved retry cannot create a different genesis pin.
 const actual={ownerPermissionId:owner.id,readerPermissionId:reader.id,ownerSubject:identity.sub};
 const verificationRef='registry-acl-'+createHash('sha256').update(JSON.stringify([
  registryId,registryParent,a.scope,a.epoch,p.targetRef,'https://accounts.google.com',identity.sub,identity.email,owner.id,readerEmail,reader.id
 ])).digest('hex');
 for(const [k,v] of Object.entries(actual))if(a[k]!==null&&a[k]!==v)fail('GAS7_REGISTRY_BINDING_CONFLICT');
 if(plan.verificationRef!==null&&plan.verificationRef!==verificationRef)fail('GAS7_REGISTRY_BINDING_CONFLICT');
 return {...plan,verificationRef,profile:{...p,authority:{...a,...actual}}};
}
