import {fail} from '../../core/security.mjs';
// Transport-independent, isolated integration boundary. No listener or live
// route registration. Each call receives trusted server-derived ingress peer
// metadata; no peer, identity, product or authority claim is accepted as truth
// from the request body. Enrollment and resume repositories still verify proof.
const routes=new Map([
 ['/_iam/r1/enroll/challenge','ENROLL_ISSUE'],
 ['/_iam/r1/enroll/complete','ENROLL_COMPLETE'],
 ['/_iam/r1/resume/challenge','RESUME_ISSUE'],
 ['/_iam/r1/resume/complete','RESUME_COMPLETE'],
 ['/_iam/r1/session/logout',null],
 ['/_iam/r1/catalog/head',null],
 ['/_iam/r1/catalog/snapshot',null],
 ['/_iam/r1/admin/lookup',null],
 ['/_iam/r1/admin/stepup','STEPUP_ISSUE'],
 ['/_iam/r1/admin/mutate','STEPUP_COMPLETE']
]);
const exact=(q,required,optional=[])=>q&&typeof q==='object'&&!Array.isArray(q)&&
 required.every(k=>Object.hasOwn(q,k))&&Object.keys(q).every(k=>required.includes(k)||optional.includes(k));
export class RenewableGateway {
 constructor({enrollment,resume,codec,catalog,rateGate,admin=null,trustLogout=null,application=null,adminReadOnly=false,withCurrent=null,staffAdmission=null}){
  if(!enrollment||!resume||!codec||!catalog||typeof rateGate?.admit!=='function')throw Error('IAM_GATEWAY_ADAPTERS_REQUIRED');
  if(trustLogout!==null&&typeof trustLogout!=='function')throw Error('IAM_LOGOUT_ADAPTER_INVALID');
  if(application!==null&&(typeof application.handles!=='function'||typeof application.handle!=='function'||typeof application.maxBytes!=='function'))throw Error('IAM_APPLICATION_INVALID');
  if(typeof adminReadOnly!=='boolean'||withCurrent!==null&&typeof withCurrent!=='function')throw Error('IAM_ADMIN_MODE');
  if(staffAdmission!==null&&(typeof staffAdmission!=='function'||!adminReadOnly||withCurrent===null))throw Error('IAM_STAFF_CONFIG');
  Object.assign(this,{enrollment,resume,codec,catalog,rateGate,admin,trustLogout,application,adminReadOnly,withCurrent,staffAdmission});
 }
 maxBytes(path){if(path==='/_iam/r1/admin/staff-admit')return 65536;return this.application?.handles(path)?this.application.maxBytes(path):path==='/_iam/r1/enroll/complete'?128*1024:32*1024;}
 handles(path){
  if(path==='/_iam/r1/admin/staff-admit')return this.staffAdmission!==null;
  if(this.adminReadOnly&&(path==='/_iam/r1/admin/stepup'||path==='/_iam/r1/admin/mutate'))return false;
  return !!this.application?.handles(path)||routes.has(path)&&(!path.startsWith('/_iam/r1/admin/')||!!this.admin)&&
  (path!=='/_iam/r1/session/logout'||!!this.trustLogout);}
 async handle({method,path,body,bearer,trustedPeer}){
  if(method!=='POST'||!this.handles(path))fail('NOT_FOUND',404);
  // Validate the local token before obtaining the cross-server interlock.
  // Anonymous enrollment/resume attempts are rate-limited and shape-checked
  // before requesting current authority.
  const rate=path==='/_iam/r1/admin/staff-admit'?'STEPUP_COMPLETE':routes.get(path);
  const admitted=async fn=>{
   if(rate&&await this.rateGate.admit(rate,trustedPeer)!==true)fail('IAM_RATE_LIMITED',429);
   return fn();
  };
  // SQL rate windows are writes as well. Do not let an ordinary request
  // change them while a DEPLOY/MANUAL parent allows only read-only startup.
  const run=fn=>this.withCurrent===null?admitted(fn):this.withCurrent({kind:'request',path},()=>admitted(fn));
  if(path==='/_iam/r1/admin/staff-admit'){
   const claims=this.codec.verify(bearer);
   return this.staffAdmission(claims,body,run);
  }
  if(this.application?.handles(path)){
   const claims=this.codec.verify(bearer);
   return run(()=>this.application.handle({path,body,claims,rateGate:this.rateGate,trustedPeer}));
  }
  if(path.startsWith('/_iam/r1/admin/')&&!this.admin)fail('NOT_FOUND',404);
  const q=body;
  switch(path){
   case '/_iam/r1/enroll/challenge':
    if(!exact(q,['purpose','iid','product']))break;
    return run(()=>this.enrollment.issue(q));
   case '/_iam/r1/enroll/complete':{
    if(!exact(q,['challengeId','idToken','spki','signature','secret'],['attestation']))break;
    return run(async()=>{const r=await this.enrollment.complete(q);return {...this.response(r.session),familyId:r.familyId};});
   }
   case '/_iam/r1/resume/challenge':
    if(!exact(q,['familyId','secret']))break;
    return run(()=>this.resume.issue(q));
   case '/_iam/r1/resume/complete':
    if(!exact(q,['familyId','challengeId','secret','signature']))break;
    return run(async()=>this.response(await this.resume.consume(q)));
   case '/_iam/r1/session/logout':
    if(!exact(q,[]))break;
    // Restrictive local device sign-out remains immediate on Android.
    // The remote SQL revoke is a real write and must not run while a
    // DEPLOY/MANUAL/other parent is active. No external positive grant is
    // checked for self-logout; a verified bearer and existing local bound
    // session still authorize only the actor's own link revocation.
    {const claims=this.codec.verify(bearer);return run(()=>this.trustLogout(claims));}
   case '/_iam/r1/admin/lookup':
    if(!exact(q,['by','value']))break;
    {const claims=this.codec.verify(bearer);return run(()=>this.admin.lookup(claims,q));}
   case '/_iam/r1/admin/stepup':
    if(!exact(q,['operation','request']))break;
    {const claims=this.codec.verify(bearer);return run(()=>this.admin.issue(claims,q));}
   case '/_iam/r1/admin/mutate':
    if(!exact(q,['operation','request','proof']))break;
    {const claims=this.codec.verify(bearer);return run(()=>this.admin.mutate(claims,q));}
   case '/_iam/r1/catalog/head':
    if(!exact(q,['scope'],['acceptSchemaVersion']))break;
    if(Object.hasOwn(q,'acceptSchemaVersion')&&q.acceptSchemaVersion!==2)fail('UNSUPPORTED_SNAPSHOT_VERSION',422);
    {const claims=this.codec.verify(bearer);return run(async()=>({source:'authoritative-sql',head:await this.catalog.read(claims,q)}));}
   case '/_iam/r1/catalog/snapshot':
    if(!exact(q,['scope','snapshotId'],['acceptSchemaVersion'])||typeof q.snapshotId!=='string')break;
    if(Object.hasOwn(q,'acceptSchemaVersion')&&q.acceptSchemaVersion!==2)fail('UNSUPPORTED_SNAPSHOT_VERSION',422);
    {const claims=this.codec.verify(bearer);return run(async()=>({source:'authoritative-sql',snapshot:await this.catalog.read(claims,q)}));}
  }
  fail('IAM_REQUEST_INVALID',422);
 }
 response(s){
  // Token issued only after the actual repository transaction commits.
  // No resume secret, Google token or key material is returned or logged.
  const identity=s.identity;
  const projection=identity&&typeof identity.subject==='string'&&
   /^[A-Za-z0-9_-]{1,128}$/.test(identity.subject)&&['OWNER','ADMIN','EDITOR','CLIENT'].includes(identity.role)&&
   (s.product!=='CLIENT'||identity.role==='CLIENT')?{subject:identity.subject,role:identity.role}:null;
  return {token:this.codec.issue(s),uid:s.uid,installationId:s.iid,product:s.product,expiresAt:s.expiresAt*1000,
   ...(projection?{identity:projection}:{})};
 }
}
