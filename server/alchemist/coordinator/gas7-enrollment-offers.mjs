// Pending R1 evidence only, not a second authority register. P22 has
// verified Google identity, attestation and PoP; GAS7 OWNER/scoped ADMIN
// alone can publish a staff grant in the existing authoritative Docs.
// A verified workload may publish only a new BASE device via the exact
// existing enrollment claim; it cannot assign or change any account role.
// All calls run under the existing GAS7 authority ScriptLock.
const fail=code=>{throw Error(code);};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const opaque=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{43}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.prototype.hasOwnProperty.call(v,x));
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function inc(v){let a=v.split(''),i=a.length-1;if(v==='9223372036854775807')fail('AUTHORITY_REVISION_LIMIT');
 while(i>=0&&a[i]==='9'){a[i]='0';i--;}if(i<0)a.unshift('1');else a[i]=String(Number(a[i])+1);return a.join('');}
export function createGas7EnrollmentOffers({storePort,codec,primitives,hash,clock=()=>Date.now()}){
 const key='gas7.iam.enrollmentOffers.v1';
 if([storePort?.get,storePort?.set,codec?.normalizeAuthority,primitives?.verifyKey,hash,clock].some(f=>typeof f!=='function'))fail('AUTHORITY_ENROLLMENT_CONFIG');
 function read(){const raw=storePort.get(key);if(raw===null)return [];
  let s;try{s=JSON.parse(raw);}catch{fail('AUTHORITY_ENROLLMENT_STATE');}
  if(!Array.isArray(s)||s.length>4||s.some(x=>!opaque(x.offerId)||!sha(x.offerDigest)||hash(x.offer)!==x.offerDigest||
    !Number.isSafeInteger(x.createdAt)||!Number.isSafeInteger(x.expiresAt)))fail('AUTHORITY_ENROLLMENT_STATE');
  return s.filter(x=>x.expiresAt>clock());}
 function save(s){const raw=JSON.stringify(s);if(raw.length>8000)fail('AUTHORITY_ENROLLMENT_CAPACITY');
  storePort.set(key,raw);if(storePort.get(key)!==raw)fail('AUTHORITY_ENROLLMENT_WRITE_UNKNOWN');}
 function validate(offer){
  if(!exact(offer,['challengeId','issuer','subject','existingUid','product','iid','publicKeySpki','keyFingerprint','evidence'])||
   !opaque(offer.challengeId)||offer.issuer!=='https://accounts.google.com'||!id(offer.subject)||
   !(offer.existingUid===null||id(offer.existingUid))||!['MASTER','CLIENT'].includes(offer.product)||
   !id(offer.iid)||!sha(offer.keyFingerprint)||!primitives.verifyKey(offer.publicKeySpki,offer.keyFingerprint))fail('AUTHORITY_ENROLLMENT_INVALID');
  const e=offer.evidence;
  if(!exact(e,['product','keyFingerprint','packageName','signerSha256','method','policyRevision'])||
   e.product!==offer.product||e.keyFingerprint!==offer.keyFingerprint||e.method!=='ANDROID_KEY_ATTESTATION_V1'||
   typeof e.packageName!=='string'||!e.packageName||e.packageName.length>255||!sha(e.signerSha256)||
   !Number.isSafeInteger(e.policyRevision)||e.policyRevision<1)fail('AUTHORITY_ENROLLMENT_INVALID');
  return offer;
 }
 function eligible(payload,o){
  const a=payload.accounts.find(x=>x.issuer===o.issuer&&x.subject===o.subject);
  const d=payload.installations.find(x=>x.iid===o.iid||x.keyFingerprint===o.keyFingerprint);
  if(a?.blocked||a&&o.existingUid!==null&&a.uid!==o.existingUid||
   !a&&o.existingUid!==null&&payload.accounts.some(x=>x.uid===o.existingUid))fail('AUTHORITY_ENROLLMENT_DENIED');
  if(d&&(d.blocked||d.iid!==o.iid||d.keyFingerprint!==o.keyFingerprint||d.publicKeySpki!==o.publicKeySpki||
    d.product!==o.product||d.deviceMode!=='PERSONAL'))fail('AUTHORITY_ENROLLMENT_DENIED');
  return {a,d};
 }
 function ownerEstablished(payload){
  const owner=payload.accounts.find(a=>a.role==='OWNER'&&!a.blocked);
  return !!owner&&payload.links.some(l=>l.uid===owner.uid&&l.product==='MASTER'&&l.deviceMode==='PERSONAL'&&l.status==='ACTIVE'&&l.admissionScope==='STAFF'&&l.staffRoleVersion===owner.roleVersion&&
   payload.installations.some(d=>d.iid===l.iid&&d.product==='MASTER'&&d.deviceMode==='PERSONAL'&&!d.blocked));
 }
 function exactBaseClaim(current,o,claim){
  return claim?.kind==='P22'&&claim.binding==='request:/_iam/r1/enroll/complete'&&
   claim.operationId===o.challengeId&&claim.floor?.digest===current.digest;
 }
 function offer(current,raw,claim=null){
  const o=validate(raw),{a,d}=eligible(current.record.authority,o);
  const first=a?.role==='OWNER'&&o.product==='MASTER'&&current.record.authority.accounts.length===1&&
    current.record.authority.installations.length===0&&current.record.authority.links.length===0;
  if(first&&(!claim||claim.binding!=='request:/_iam/r1/enroll/complete'||claim.floor?.digest!==current.digest))fail('AUTHORITY_ENROLLMENT_DENIED');
  const autoBase=!first&&!d&&(a||o.existingUid===null)&&
   ownerEstablished(current.record.authority)&&exactBaseClaim(current,o,claim);
  const s=read(),offerDigest=hash(o),old=s.find(x=>x.offerId===o.challengeId||x.offer.iid===o.iid);
  if(old){if(old.offerId!==o.challengeId||old.offerDigest!==offerDigest||first&&!equal(old.firstClaim,claim)||
    !!old.baseClaim!==!!autoBase||autoBase&&!equal(old.baseClaim,claim))fail('AUTHORITY_ENROLLMENT_CONFLICT');
   return {offerId:old.offerId,offerDigest,state:'PENDING'};}
  if(s.length>=4)fail('AUTHORITY_ENROLLMENT_CAPACITY');
  const createdAt=clock(),entry={offerId:o.challengeId,offerDigest,offer:o,createdAt,expiresAt:createdAt+86400000,...(first?{firstClaim:claim}:{}),...(autoBase?{baseClaim:claim}:{})};
  save([...s,entry]);return {offerId:entry.offerId,offerDigest,state:'PENDING'};
 }
 function actorCan(actor,a,o){
  if(actor?.verified!==true||!['OWNER','ADMIN'].includes(actor.role))return false;
  if(o.product==='MASTER')return !!a&&a.uid!==actor.uid&&['ADMIN','EDITOR'].includes(a.role)&&
    (actor.role==='OWNER'||actor.canManageSubordinateRoles===true&&!a.canManageSubordinateRoles);
  if(actor.role==='OWNER')return true;
  return o.product==='CLIENT'&&(!a||a.uid!==actor.uid&&['CLIENT','EDITOR','AUTHOR'].includes(a.role));
 }
 function list(current,actor){
  return read().flatMap(e=>{
   let a;try{a=eligible(current.record.authority,e.offer).a;}catch{return [];}
   if(!actorCan(actor,a,e.offer))return [];
   const o=e.offer;return [{offerId:e.offerId,offerDigest:e.offerDigest,product:o.product,subject:o.subject,
    existingUid:o.existingUid,packageName:o.evidence.packageName,keyFingerprint:o.keyFingerprint,createdAt:e.createdAt,expiresAt:e.expiresAt}];
  });
 }
 function plan(current,actor,{offerId,offerDigest}){
  const e=read().find(x=>x.offerId===offerId&&x.offerDigest===offerDigest);if(!e)fail('AUTHORITY_ENROLLMENT_OFFER_REQUIRED');
  const o=validate(e.offer),payload=codec.normalizeAuthority(current.record.authority),{a,d}=eligible(payload,o);
  if(!actorCan(actor,a,o))fail('AUTHORITY_TARGET_DENIED');
  return planDevice(payload,o,a,d,o.product==='MASTER'?'STAFF':'BASE');
 }
 function planDevice(payload,o,a,d,admissionScope='BASE'){
  const uid=a?.uid??o.existingUid??o.challengeId;
  if(!a&&payload.accounts.some(x=>x.uid===uid))fail('AUTHORITY_ENROLLMENT_CONFLICT');
  const device={iid:o.iid,product:o.product,deviceMode:'PERSONAL',publicKeySpki:o.publicKeySpki,
   keyFingerprint:o.keyFingerprint,keyVersion:'1',verificationMethod:o.evidence.method,
   verificationPolicyRevision:String(o.evidence.policyRevision),packageName:o.evidence.packageName,
   signerSha256:o.evidence.signerSha256,blocked:false,installationGeneration:'1'};
  const link={uid,iid:o.iid,product:o.product,deviceMode:'PERSONAL',status:'ACTIVE',trustRevision:'1',...(o.product==='MASTER'?{admissionScope,...(admissionScope==='STAFF'?{staffRoleVersion:a.roleVersion}:{})}:{})};
  if(d){
   // Only exact previously committed admission can be read back. Never
   // turn a revoked/blocked/other-account link into a new positive grant.
   if(!equal(d,device)||!a||!payload.links.some(l=>equal(l,link)))fail('AUTHORITY_ENROLLMENT_CONFLICT');
   return {changed:false,authority:payload,uid,iid:o.iid};
  }
  if(!a)payload.accounts.push({uid,issuer:o.issuer,subject:o.subject,role:'CLIENT',roleVersion:1,
   canManageSubordinateRoles:false,blocked:false,userGeneration:'1'});
  payload.installations.push(device);payload.links.push(link);payload.securityRevision=inc(payload.securityRevision);
  return {changed:true,authority:codec.normalizeAuthority(payload),uid,iid:o.iid};
 }
 // Only the first attested OWNER MASTER device, tied to the exact verified
 // P22 enrollment claim. Never reuse this path to re-enable or replace devices.
 function firstOwnerPlan(current,claim){
  const payload=codec.normalizeAuthority(current.record.authority);
  if(payload.accounts.length!==1||payload.installations.length||payload.links.length)return null;
  const entries=read().filter(e=>equal(e.firstClaim,claim));
  if(entries.length===0)return null;
  if(entries.length!==1||claim.floor.digest!==current.digest)fail('AUTHORITY_ENROLLMENT_CONFLICT');
  const e=entries[0],o=validate(e.offer),{a,d}=eligible(payload,o);
  if(!a||a.role!=='OWNER'||a.blocked||o.product!=='MASTER'||d)fail('AUTHORITY_ENROLLMENT_DENIED');
  return {...planDevice(payload,o,a,d,'STAFF'),offerId:e.offerId,offerDigest:e.offerDigest};
 }
 // Automatic admission is BASE-only for CLIENT and MASTER. No old device is
 // reactivated and no role, delegation, or existing account is rewritten.
 function autoBasePlan(current,claim){
  const payload=codec.normalizeAuthority(current.record.authority);
  const entries=read().filter(e=>e.baseClaim&&equal(e.baseClaim,claim));
  if(entries.length===0)return null;
  if(entries.length!==1)fail('AUTHORITY_ENROLLMENT_CONFLICT');
  const e=entries[0],o=validate(e.offer),{a,d}=eligible(payload,o);
  if(d||(!a&&o.existingUid!==null)||!ownerEstablished(payload)||
    !exactBaseClaim(current,o,claim))fail('AUTHORITY_ENROLLMENT_DENIED');
  return {...planDevice(payload,o,a,d),offerId:e.offerId,offerDigest:e.offerDigest};
 }
 function remove({offerId,offerDigest}){save(read().filter(x=>x.offerId!==offerId||x.offerDigest!==offerDigest));}
 return Object.freeze({offer,list,plan,firstOwnerPlan,autoBasePlan,remove});
}
