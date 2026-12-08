import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createGas7PrivateBindings,deriveGas7Provisioning} from '../coordinator/mvp-private-bindings.mjs';
const hash=s=>createHash('sha256').update(s).digest('hex');
const sourceSha='a'.repeat(40),commitSha='c'.repeat(40),owner='fixture-owner',aud='fixture-web.apps.googleusercontent.com';
const uuid=n=>'00000000-0000-4000-8000-00000000000'+n;
const operationId='00000000-0000-7000-8000-000000000001',startupOperationId='fixture-startup';
const authority={documentId:'1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4',parentId:'0ABrLaZRM6rT6Uk9PVA',
 ownerPermissionId:'fixture-owner-acl',readerPermissionId:'fixture-reader-acl',scope:'fixture-scope',epoch:'fixture-epoch',ownerSubject:owner};
function fixture(){
 const profile={mode:'MVP_MANUAL',authority,googleAudience:aud,targetRef:'fixture-target',r1Environment:'fixture-r1',
  r1Audience:'fixture-audience',serverId:'fixture-server',environment:'fixture-env',environmentId:uuid(2),
  effectMachineSubject:'fixture-workload',effectMachineAudience:'fixture-workload-audience',
  provider:{projectId:uuid(1),environmentId:uuid(2),serviceId:uuid(3),sourceId:uuid(4),
  branch:'deploy/task26-hobby-context',sourceRef:'refs/heads/deploy/task26-hobby-context',gitUrl:'https://github.com/luxhypnomaster/sulfi-hypnotherapy',
  rootDirectory:'onreza26',approvedCommitSha:commitSha,recoveryReleaseId:null,recoveryDeploymentId:null,recoveryCommitSha:null,recoveryDigestAlgorithm:null,recoveryDigest:null}};
 // Synthetic credential only for the in-memory provider-read metadata test.
 const token='nrz_'+'X'.repeat(32);
 const plan={ownerUid:'fixture-new-uid',genesisOperationId:'fixture-genesis',verificationRef:'fixture-verification',
  profile,providerRead:{projectId:uuid(1),environmentId:uuid(2),permissions:['deployments.read'],
  credentialSha256:hash(token),evidenceRef:'fixture-provider-read',validUntil:10000},providerWrite:null};
 const config={fullSourceVerified:true,ownerSubject:owner,ownerEmail:'fixture@example.test',ciAudience:'fixture-ci.apps.googleusercontent.com',
  androidWebAudience:aud,projectFolderId:'fixture-folder',sourceSha,gas7ProvisioningDigest:hash(JSON.stringify(plan))};
 const d=deriveGas7Provisioning(plan,config,sourceSha);
 const current={record:d.record,digest:hash(JSON.stringify(d.record))};
 const map=new Map([['gas7.mvp.profile.v1',JSON.stringify(d.profile)],['gas7.mvp.provisioned.'+sourceSha,config.gas7ProvisioningDigest],
  ['ALCHEMIST_OWNER_SUB',owner],['ALCHEMIST_GOOGLE_WEB_CLIENT_ID',aud],['gas7.mvp.provider.read.v1',token]]);
 const storePort={get:k=>map.get(k)??null,set:(k,v)=>map.set(k,v),sha256:hash};
 const b=createGas7PrivateBindings({storePort,ScriptApp:{getScriptId:()=> '1810esAOGDfsUf6EYdT9y7uY5_v0dzBmb5YSfwPZkxtZJsKw_ByEre0Vc'},
  Drive:{Files:{get(){throw Error('ARCHIVE_NOT_ALLOWED_IN_GREENFIELD')}}},sourceSha,
  verifyMachineIdentity:(credential,s,a)=>credential==='fixture-owner-token'&&s===owner&&a===config.ciAudience?owner:null,
  initialConfig:config,primitives:{verifyKey:()=>false},clock:()=>1000});
 const pin={version:1,sourceSha,targetRef:profile.targetRef,scope:authority.scope,epoch:authority.epoch,
  operationId,commitSha,authorityDigest:current.digest,previous:{deploymentId:uuid(5),releaseId:uuid(6),generation:'66',commitSha:'b'.repeat(40)},
  backupReceiptDigest:null,drainEvidenceRef:'fixture-drain',deliveryEvidenceRef:'fixture-delivery',
  deliveryMode:'GREENFIELD_AUTO',releaseRef:'refs/heads/'+profile.provider.branch,promotionEvidenceRef:'fixture-promotion',
  cutoverEvidenceRef:'fixture-cutover',installationAuthorizationRef:'fixture-authorized-isolated-target',database:'fixture-db',
  startupOperationId,validUntil:10000};
 const set=p=>map.set('gas7.mvp.deployAdmission.v1',JSON.stringify(p));set(pin);
 const parent={kind:'DEPLOY',operationId,binding:'deploy:'+commitSha};
 const authorize=phase=>b.authorizeDeploy({credential:'fixture-owner-token',current,operationId,binding:parent.binding,phase});
 const startup={parentOperationId:operationId,claim:{operationId:startupOperationId,binding:'startup',floor:{digest:current.digest}},
  outcome:'SETTLED',receiptId:startupOperationId};
 return {b,current,pin,parent,set,authorize,startup};
}
test('initial delivery admits an isolated target authorization, not invented pre-install SQL proof',()=>{
 const f=fixture(),p=f.authorize('CLAIM');
 assert.equal(p.database,'fixture-db');assert.equal(p.backupReceiptDigest,null);
 assert.equal(f.b.admitStartupClaim(f.current,f.parent,startupOperationId),true);
 assert.deepEqual(f.b.startupBackup(f.current,f.parent),{mode:'GREENFIELD',operationId,startupOperationId,database:'fixture-db',
  targetRef:'fixture-target',installationAuthorizationRef:'fixture-authorized-isolated-target'});
 assert.throws(()=>f.b.admitStartupClaim(f.current,f.parent,'other'),/GREENFIELD_DEPLOY_ADMISSION_REQUIRED/);
 assert.throws(()=>f.b.admitStartupClaim(f.current,null,startupOperationId),/GREENFIELD_DEPLOY_ADMISSION_REQUIRED/);
 const {installationAuthorizationRef,...old}=f.pin;f.set({...old,virginEvidenceRef:'old-proof'});
 assert.throws(()=>f.authorize('CLAIM'),/GREENFIELD_DEPLOY_ADMISSION_REQUIRED/);
});
test('greenfield marker requires exact startup settlement and cannot authorize a second initial deployment',()=>{
 const f=fixture(),p=f.authorize('CLAIM');
 assert.throws(()=>f.b.assertGreenfieldInstalled(),/GREENFIELD_DELIVERY_REQUIRED/);
 for(const x of [null,{...f.startup,outcome:'DENIED'},{...f.startup,receiptId:'wrong'},
  {...f.startup,claim:{...f.startup.claim,operationId:'wrong'}},{...f.startup,parentOperationId:'wrong'}]){
  assert.throws(()=>f.b.markGreenfieldDelivery(p,x),/GREENFIELD_DELIVERY_STATE/);
 }
 assert.equal(f.b.markGreenfieldDelivery(p,f.startup),true);
 assert.equal(f.b.markGreenfieldDelivery(p,f.startup),true);
 assert.equal(f.b.assertGreenfieldInstalled(),true);
 assert.throws(()=>f.authorize('CLAIM'),/GREENFIELD_ALREADY_INSTALLED/);
});
