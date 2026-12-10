import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createR1AuthorityCodec,effectiveLinkRole} from '../coordinator/r1-authority-codec.mjs';
import {createGas7EnrollmentOffers} from '../coordinator/gas7-enrollment-offers.mjs';

const issuer='https://accounts.google.com', ownerSubject='ownerSubject', ownerUid='ownerUid';
const account=(uid,subject,role='CLIENT',blocked=false)=>({uid,issuer,subject,role,roleVersion:1,canManageSubordinateRoles:role==='ADMIN',blocked,userGeneration:'1'});
const device=(iid,product,fingerprint,blocked=false)=>({iid,product,deviceMode:'PERSONAL',publicKeySpki:'publicKey_'+iid,keyFingerprint:fingerprint,keyVersion:'1',verificationMethod:'ANDROID_KEY_ATTESTATION_V1',verificationPolicyRevision:'1',packageName:product==='CLIENT'?'com.alchemic.client':'com.alchemic.master',signerSha256:'c'.repeat(64),blocked,installationGeneration:'1'});
const link=(uid,d,status='ACTIVE')=>({uid,iid:d.iid,product:d.product,deviceMode:'PERSONAL',status,trustRevision:'1'});
const codec=createR1AuthorityCodec({ownerSubject});
const fixture=({established=true,accounts=[],devices=[],links=[],ownerBlocked=false}={})=>{
 const d=device('ownerDevice','MASTER','a'.repeat(64));
 const authority=codec.normalizeAuthority({schemaVersion:1,securityRevision:'1',accounts:[account(ownerUid,ownerSubject,'OWNER',ownerBlocked),...accounts],installations:[...(established?[d]:[]),...devices],links:[...(established?[{...link(ownerUid,d),...(ownerBlocked?{}:{admissionScope:'STAFF',staffRoleVersion:1})}]:[]),...links]});
 const current={digest:'f'.repeat(64),record:{authority}}, values=new Map();
 const offers=createGas7EnrollmentOffers({storePort:{get:k=>values.get(k)??null,set:(k,v)=>values.set(k,v)},codec,primitives:{verifyKey:()=>true},hash:x=>createHash('sha256').update(JSON.stringify(x)).digest('hex'),clock:()=>1000});
 const o={challengeId:'z'.repeat(43),issuer,subject:'clientSubject',existingUid:null,product:'CLIENT',iid:'freshDevice',publicKeySpki:'publicKey_freshDevice',keyFingerprint:'b'.repeat(64),evidence:{product:'CLIENT',keyFingerprint:'b'.repeat(64),packageName:'com.alchemic.client',signerSha256:'c'.repeat(64),method:'ANDROID_KEY_ATTESTATION_V1',policyRevision:1}};
 const claim={kind:'P22',binding:'request:/_iam/r1/enroll/complete',operationId:o.challengeId,floor:{digest:current.digest}};
 return {current,offers,o,claim};
};
test('fresh CLIENT exact claim adds only CLIENT account/device/link',()=>{
 const {current,offers,o,claim}=fixture();
 const receipt=offers.offer(current,o,claim);assert.equal(receipt.state,'PENDING');
 assert.deepEqual(offers.offer(current,o,claim),receipt);
 const p=offers.autoBasePlan(current,claim);assert.equal(p.changed,true);
 assert.deepEqual(p.authority.accounts.find(a=>a.uid===ownerUid),current.record.authority.accounts[0]);
 assert.deepEqual(p.authority.accounts.find(a=>a.uid===p.uid),account(o.challengeId,o.subject));
 assert.equal(p.authority.links.find(l=>l.iid===o.iid).product,'CLIENT');
 assert.equal(p.authority.installations.find(d=>d.iid===o.iid).product,'CLIENT');
 assert.equal(p.authority.securityRevision,'2');assert.equal(current.record.authority.installations.length,1);
});
test('existing ADMIN account keeps exact role and delegation; new link is CLIENT',()=>{
 const a=account('adminUid','clientSubject','ADMIN');const {current,offers,o,claim}=fixture({accounts:[a]});o.existingUid=a.uid;
 offers.offer(current,o,claim);const p=offers.autoBasePlan(current,claim);
 assert.deepEqual(p.authority.accounts,current.record.authority.accounts);assert.equal(p.uid,a.uid);assert.equal(p.authority.links.find(l=>l.iid===o.iid).product,'CLIENT');
});
test('virgin owner bootstrap not displaced by CLIENT',()=>{const {current,offers,o,claim}=fixture({established:false});offers.offer(current,o,claim);assert.equal(offers.autoBasePlan(current,claim),null)});
test('blocked owner does not authorize new automatic grants',()=>{const {current,offers,o,claim}=fixture({ownerBlocked:true});offers.offer(current,o,claim);assert.equal(offers.autoBasePlan(current,claim),null)});
test('existing ADMIN on new MASTER receives BASE only',()=>{
 const a=account('adminUid','clientSubject','ADMIN');const {current,offers,o,claim}=fixture({accounts:[a]});o.existingUid=a.uid;o.product='MASTER';o.evidence.product='MASTER';o.evidence.packageName='com.alchemic.master';
 offers.offer(current,o,claim);const p=offers.autoBasePlan(current,claim);assert.equal(p.authority.links.find(l=>l.iid===o.iid).admissionScope,'BASE');assert.equal(effectiveLinkRole(a,p.authority.links.find(l=>l.iid===o.iid)),'CLIENT');assert.deepEqual(p.authority.accounts,current.record.authority.accounts);
});
test('new ordinary MASTER account receives BASE',()=>{const {current,offers,o,claim}=fixture();o.product='MASTER';o.evidence.product='MASTER';o.evidence.packageName='com.alchemic.master';offers.offer(current,o,claim);const p=offers.autoBasePlan(current,claim);assert.equal(p.authority.links.find(l=>l.iid===o.iid).admissionScope,'BASE');assert.equal(p.authority.accounts.find(a=>a.uid===p.uid).role,'CLIENT')});
test('wrong claim, operation or predecessor cannot publish',()=>{
 const {current,offers,o,claim}=fixture();offers.offer(current,o,claim);assert.equal(offers.autoBasePlan(current,{...claim,operationId:'other'}),null);
 assert.equal(offers.autoBasePlan(current,{...claim,kind:'DEPLOY'}),null);assert.throws(()=>offers.autoBasePlan({...current,digest:'e'.repeat(64)},claim),/AUTHORITY_ENROLLMENT_DENIED/);
});
test('unknown local UID cannot be recreated automatically',()=>{const {current,offers,o,claim}=fixture();o.existingUid='unknownUid';offers.offer(current,o,claim);assert.equal(offers.autoBasePlan(current,claim),null)});
test('blocked identity denied before pending offer',()=>{const {current,offers,o,claim}=fixture({accounts:[account('blockedUid','clientSubject','CLIENT',true)]});assert.throws(()=>offers.offer(current,o,claim),/AUTHORITY_ENROLLMENT_DENIED/)});
test('revoked existing device cannot be automatically reactivated',()=>{
 const a=account('clientUid','clientSubject'),d=device('freshDevice','CLIENT','b'.repeat(64));const {current,offers,o,claim}=fixture({accounts:[a],devices:[d],links:[link(a.uid,d,'REVOKED')]});o.existingUid=a.uid;offers.offer(current,o,claim);assert.equal(offers.autoBasePlan(current,claim),null);
});
test('blocked device denied',()=>{
 const a=account('clientUid','clientSubject'),d=device('freshDevice','CLIENT','b'.repeat(64),true);const {current,offers,o,claim}=fixture({accounts:[a],devices:[d],links:[link(a.uid,d,'BLOCKED')]});assert.throws(()=>offers.offer(current,o,claim),/AUTHORITY_ENROLLMENT_DENIED/);
});
test('existing first OWNER admission is unchanged',()=>{
 const {current,offers,o,claim}=fixture({established:false});o.subject=ownerSubject;o.existingUid=ownerUid;o.product='MASTER';o.evidence.product='MASTER';o.evidence.packageName='com.alchemic.master';
 offers.offer(current,o,claim);assert.equal(offers.autoBasePlan(current,claim),null);
 const p=offers.firstOwnerPlan(current,claim);assert.equal(p.uid,ownerUid);assert.equal(p.authority.accounts.length,1);assert.equal(p.authority.installations[0].product,'MASTER');assert.equal(p.authority.links[0].admissionScope,'STAFF');
});

test('STAFF is exact-device, explicit and invalidated by role change and reassign',()=>{
 const a={...account('adminUid','adminSubject','ADMIN'),canManageSubordinateRoles:false},d=device('staffDevice','MASTER','b'.repeat(64));
 const {current}=fixture({accounts:[a],devices:[d],links:[{...link(a.uid,d),admissionScope:'BASE'}]});
 const actor={verified:true,uid:ownerUid,iid:'ownerDevice',role:'OWNER'};
 const q={uid:a.uid,iid:d.iid,expectedRoleVersion:1,expectedTrustRevision:'1',actorUid:actor.uid,actorIid:actor.iid};
 const p=codec.plan(current.record.authority,actor,'STAFF_ADMIT',q);
 const l=p.authority.links.find(x=>x.iid===d.iid);assert.equal(l.trustRevision,'2');assert.equal(effectiveLinkRole(a,l),'ADMIN');
 assert.throws(()=>codec.plan(p.authority,actor,'STAFF_ADMIT',q),/AUTHORITY_VERSION_CONFLICT/);
 const n=codec.plan(p.authority,actor,'ROLE_SET',{requestId:'role1',accountId:a.uid,expectedRoleVersion:1,role:'CLIENT',canManageSubordinateRoles:false});
 const m=codec.plan(n.authority,actor,'ROLE_SET',{requestId:'role2',accountId:a.uid,expectedRoleVersion:2,role:'ADMIN',canManageSubordinateRoles:false});
 assert.equal(effectiveLinkRole(m.authority.accounts.find(x=>x.uid===a.uid),m.authority.links.find(x=>x.iid===d.iid)),'CLIENT');
 assert.equal(m.authority.links.find(x=>x.iid===d.iid).trustRevision,'3');
});
test('legacy link never confers staff; BASE owner cannot approve',()=>{
 const a=account('adminUid','adminSubject','ADMIN'),d=device('staffDevice','MASTER','b'.repeat(64));
 const {current}=fixture({accounts:[a],devices:[d],links:[link(a.uid,d)]});
 assert.equal(effectiveLinkRole(a,link(a.uid,d)),'CLIENT');
 const p=current.record.authority;p.links.find(x=>x.uid===ownerUid).admissionScope='BASE';delete p.links.find(x=>x.uid===ownerUid).staffRoleVersion;
 const actor={verified:true,uid:ownerUid,iid:'ownerDevice',role:'OWNER'};
 assert.throws(()=>codec.plan(p,actor,'STAFF_ADMIT',{uid:a.uid,iid:d.iid,expectedRoleVersion:1,expectedTrustRevision:'1',actorUid:ownerUid,actorIid:'ownerDevice'}),/AUTHORITY_ACTOR_DENIED/);
});
