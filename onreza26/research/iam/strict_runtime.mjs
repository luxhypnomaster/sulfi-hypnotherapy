import {AsyncLocalStorage} from 'node:async_hooks';
import {AndroidBuildPolicy} from './android_build_policy.mjs';
import {AndroidRevocations,createAndroidAttestationVerifier,createLocalAttestationRunner} from './android_attestation.mjs';
import {createEnrollmentGoogleVerifier} from './enrollment_google.mjs';
import {EnrollmentRepository} from './enrollment_repository.mjs';
import {ResumeRepository} from './resume_repository.mjs';
import {StepUpRepository} from './stepup_repository.mjs';
import {TrustControl} from './trust_control.mjs';
import {RenewableTokenCodec,RenewableCatalogRepository} from './renewable_token.mjs';
import {RenewableAdmin} from './renewable_admin.mjs';
import {AuthRateGate} from './auth_rate_gate.mjs';
import {RenewableGateway} from './renewable_gateway.mjs';
import {createRenewableHttpHandler} from './renewable_http.mjs';
import {createP22Application} from './p22_application.mjs';
import {recordAccount} from '../../adapters/admin_facts.mjs';
import {fail} from '../../core/security.mjs';

// Isolated composition candidate. Returns only a private HTTP handler,
// not mutable repository/gateway components. No listen(), migration, startup,
// or automatic provider configuration. Do not mount in active compute.mjs
// until deployment, independent security authority and backup gates are met.
export function createStrictIamHandler({repository,environment,audience,googleAudience,
 ownerSubjects,buildPolicy,sessionKey,legacySessionKey,rateKey,ratePolicies,
 javaPath,classpath,peerFromRequest,enabled=false,allowNew=false,adminEnabled=false,rolePublication=null,applicationConfig=null,mvpAuthority=null,directAuthority=null,staffAdmission=null,
 clock=()=>Math.floor(Date.now()/1000)}){
 if(typeof repository?.transaction!=='function'||typeof peerFromRequest!=='function'||
    !Array.isArray(ownerSubjects)||!ownerSubjects.length||
    typeof enabled!=='boolean'||typeof allowNew!=='boolean'||typeof adminEnabled!=='boolean'||
    ![sessionKey,rateKey].every(k=>Buffer.isBuffer(k)&&k.length>=32)||
    legacySessionKey!==null&&(!Buffer.isBuffer(legacySessionKey)||legacySessionKey.length<32)||
    rateKey.equals(sessionKey)||legacySessionKey!==null&&rateKey.equals(legacySessionKey))throw Error('IAM_RUNTIME_CONFIG_REQUIRED');
 if(mvpAuthority!==null&&(rolePublication!==null||
    [mvpAuthority.withCurrent,mvpAuthority.assertGrant,mvpAuthority.admitEnrollment,mvpAuthority.enrollmentDevice,mvpAuthority.offerEnrollment].some(f=>typeof f!=='function')))
  throw Error('IAM_MVP_AUTHORITY_CONFIG');
 if(directAuthority!==null&&(mvpAuthority!==null||rolePublication!==null||
    [directAuthority.withCurrent,directAuthority.assertGrant,directAuthority.authorizeLocalEnrollment].some(f=>typeof f!=='function')))throw Error('IAM_DIRECT_AUTHORITY_CONFIG');
 const currentAuthority=directAuthority??mvpAuthority;
 if(currentAuthority===null&&adminEnabled&&enabled&&(!rolePublication||typeof rolePublication.assertCurrent!=='function'||typeof rolePublication.mutate!=='function'))throw Error('REGISTER_PUBLICATION_REQUIRED');
 if(staffAdmission!==null&&(typeof staffAdmission!=='function'||mvpAuthority===null||typeof mvpAuthority.currentHead!=='function'))throw Error('IAM_STAFF_CONFIG');
 const necessary=['ENROLL_ISSUE','ENROLL_COMPLETE','RESUME_ISSUE','RESUME_COMPLETE',
  ...(adminEnabled?['STEPUP_ISSUE','STEPUP_COMPLETE']:[])];
 if(!ratePolicies||necessary.some(a=>!Object.hasOwn(ratePolicies,a)))throw Error('IAM_RATE_POLICY_REQUIRED');
 const policy=new AndroidBuildPolicy(buildPolicy);
 const assertCurrentBuildPolicy=policy.assertCurrent.bind(policy);
 const verifyGoogle=createEnrollmentGoogleVerifier({audience:googleAudience});
 const verifyAttestation=createAndroidAttestationVerifier({policy,revocations:new AndroidRevocations(),
  runVerifier:createLocalAttestationRunner({javaPath,classpath})});
 const codec=new RenewableTokenCodec({key:sessionKey,legacyKey:legacySessionKey,environment,clock});
 const gate=new AuthRateGate(repository,{key:rateKey,policies:ratePolicies,clock});
 // Route admission charges SQL rate state exactly once. A request-local
 // permit satisfies the internal enrollment/step-up guards without a second
 // DB request. No ambient/global boolean or client-supplied permit.
 const requests=new AsyncLocalStorage();
 const rateGate={async admit(action,peer){
  const ctx=requests.getStore();
  if(!ctx||ctx.action!==null||ctx.used||ctx.peer!==peer)return false;
  const ok=await gate.admit(action,peer);
  if(ok)ctx.action=action;
  return ok;
 }};
 const guard=prefix=>async({phase})=>{
  const ctx=requests.getStore();
  if(!ctx||ctx.used||!['issue','complete'].includes(phase)||ctx.action!==prefix+'_'+phase.toUpperCase())return false;
  ctx.used=true;return true;
 };
 const catalog=new RenewableCatalogRepository(repository,{ownerSubjects,assertCurrentBuildPolicy,clock,
  assertExternalGrant:currentAuthority===null?null:binding=>currentAuthority.assertGrant(binding)});
 const assertAccess=currentAuthority===null?null:async(c,s)=>{
  const actor=await catalog.actor(c,{sid:s.sid,sub:s.uid,iid:s.iid,rv:s.roleVersion,product:s.product});
  const identities=(await c.query("SELECT subject FROM p22_stage26.identities WHERE uid=$1 AND issuer='https://accounts.google.com'",[actor.uid])).rows;
  if(identities.length!==1||typeof identities[0].subject!=='string'||
   !/^[A-Za-z0-9_-]{1,128}$/.test(identities[0].subject)||
   !['OWNER','ADMIN','EDITOR','CLIENT'].includes(actor.role)||
   actor.product==='CLIENT'&&actor.role!=='CLIENT')throw Error('IAM_R1_IDENTITY_MISMATCH');
  return {subject:identities[0].subject,role:actor.role};
 };
 const enrollment=new EnrollmentRepository(repository,{environment,audience,googleAudience,
  verifyGoogle,verifyAttestation,assertCurrentBuildPolicy,admitAttempt:guard('ENROLL'),allowNew,clock,
  resolveAdmission:mvpAuthority===null?null:binding=>mvpAuthority.admitEnrollment(binding),assertAccess,
  authorizeLocalEnrollment:directAuthority===null?null:binding=>directAuthority.authorizeLocalEnrollment(binding),
  resolveExternalDevice:mvpAuthority===null?null:binding=>mvpAuthority.enrollmentDevice(binding),
  offerEnrollment:mvpAuthority===null?null:(binding,c)=>mvpAuthority.offerEnrollment(binding,c),
  recordEnrollment:applicationConfig===null?null:(c,uid,info)=>recordAccount({adminV1:true,clock,iamLookupKey:null},c,uid,info)});
 const resume=new ResumeRepository(repository,{environment,audience,assertCurrentBuildPolicy,assertAccess,clock});
 const logoutControl=new TrustControl(repository,{ownerSubjects,assertCurrentBuildPolicy,clock,assertStepUp:async()=>false});
 let admin=null,stepUp=null;
 if(adminEnabled){
  stepUp=new StepUpRepository(repository,{environment,audience,googleAudience,verifyGoogle,
   assertCurrentBuildPolicy,admitAttempt:guard('STEPUP'),clock});
  admin=new RenewableAdmin(repository,{catalog,stepUp,ownerSubjects,googleAudience,clock,rolePublication});
 }
 if(applicationConfig!==null&&!adminEnabled)throw Error('IAM_APPLICATION_REQUIRES_ADMIN_GUARD');
 if(legacySessionKey!==null&&applicationConfig?.mediaKey?.equals(legacySessionKey)||applicationConfig?.mediaKey?.equals(rateKey))throw Error('IAM_APPLICATION_KEY_CONFLICT');
 // The MVP actor already requires the external grant. Reuse the application
 // guard without enabling the former SQL role writer.
 const appPublication=currentAuthority===null?rolePublication:{assertCurrent:(c,claims)=>catalog.actor(c,claims)};
 const application=applicationConfig===null?null:createP22Application({...applicationConfig,repository,catalog,rolePublication:appPublication,stepUp,ownerSubjects,googleAudience,clock,sessionKey});
 // The real GAS7 interlock covers SQL commit and protected storage I/O.
 // The gateway admits local token/rate/shape checks before acquiring it.
 // Logout only restricts local state and remains possible during outage.
 const exact=(v,ks)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
 const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
 async function admitStaff(claims,q,run){
  if(!exact(q,['targetRef','operation','requestId','expectedDigest','request','proof'])||q.operation!=='STAFF_ADMIT'||
     !id(q.targetRef)||!id(q.requestId)||!/^[a-f0-9]{64}$/.test(q.expectedDigest??'')||
     !exact(q.request,['uid','iid','expectedRoleVersion','expectedTrustRevision','actorUid','actorIid'])||
     ![q.request.uid,q.request.iid,q.request.actorUid,q.request.actorIid].every(id)||
     !Number.isSafeInteger(q.request.expectedRoleVersion)||q.request.expectedRoleVersion<1||
     typeof q.request.expectedTrustRevision!=='string'||!/^[1-9][0-9]{0,18}$/.test(q.request.expectedTrustRevision)||
     !exact(q.proof,['challengeId','idToken','signature'])||typeof q.proof.challengeId!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(q.proof.challengeId)||
     typeof q.proof.idToken!=='string'||!q.proof.idToken||q.proof.idToken.length>16384||
     typeof q.proof.signature!=='string'||!q.proof.signature||q.proof.signature.length>108)
   fail('IAM_REQUEST_INVALID',422);
  const a=await run(()=>repository.transaction(async c=>{
   const actor=await catalog.actor(c,claims);
   if(actor.product!=='MASTER'||!(actor.role==='OWNER'||actor.role==='ADMIN'&&actor.canManageSubordinateRoles)||
      actor.uid!==q.request.actorUid||actor.iid!==q.request.actorIid||actor.uid===q.request.uid||
      mvpAuthority.currentHead().digest!==q.expectedDigest)fail('IAM_EXTERNAL_GRANT_DENIED',403);
   return actor;
  }));
  // The actual ordinary effect has settled before obtaining exclusive ownership.
  return staffAdmission(q,a);
 }
 const gateway=new RenewableGateway({enrollment,resume,codec,catalog,admin,rateGate,application,
  staffAdmission:staffAdmission===null?null:admitStaff,
  adminReadOnly:currentAuthority!==null,
  withCurrent:currentAuthority===null?null:(purpose,fn)=>currentAuthority.withCurrent(purpose,fn),
  trustLogout:claims=>logoutControl.logout(claims)});
 const http=createRenewableHttpHandler({gateway,enabled,peerFromRequest:async req=>{
  const peer=await peerFromRequest(req);
  const ctx=requests.getStore();if(ctx)ctx.peer=peer;
  return peer;
 }});
 return (req,res)=>requests.run({action:null,used:false,peer:null},()=>http(req,res));
}
