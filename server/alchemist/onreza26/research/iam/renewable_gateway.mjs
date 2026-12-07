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
 constructor({enrollment,resume,codec,catalog,rateGate,admin=null,trustLogout=null,application=null,adminReadOnly=false}){
  if(!enrollment||!resume||!codec||!catalog||typeof rateGate?.admit!=='function')throw Error('IAM_GATEWAY_ADAPTERS_REQUIRED');
  if(trustLogout!==null&&typeof trustLogout!=='function')throw Error('IAM_LOGOUT_ADAPTER_INVALID');
  if(application!==null&&(typeof application.handles!=='function'||typeof application.handle!=='function'||typeof application.maxBytes!=='function'))throw Error('IAM_APPLICATION_INVALID');
  if(typeof adminReadOnly!=='boolean')throw Error('IAM_ADMIN_MODE');
  Object.assign(this,{enrollment,resume,codec,catalog,rateGate,admin,trustLogout,application,adminReadOnly});
 }
 maxBytes(path){return this.application?.handles(path)?this.application.maxBytes(path):path==='/_iam/r1/enroll/complete'?128*1024:32*1024;}
 handles(path){
  if(this.adminReadOnly&&(path==='/_iam/r1/admin/stepup'||path==='/_iam/r1/admin/mutate'))return false;
  return !!this.application?.handles(path)||routes.has(path)&&(!path.startsWith('/_iam/r1/admin/')||!!this.admin)&&
  (path!=='/_iam/r1/session/logout'||!!this.trustLogout);}
 async handle({method,path,body,bearer,trustedPeer}){
  if(method!=='POST'||!this.handles(path))fail('NOT_FOUND',404);
  if(this.application?.handles(path))return this.application.handle({path,body,claims:this.codec.verify(bearer),rateGate:this.rateGate,trustedPeer});
  if(path.startsWith('/_iam/r1/admin/')&&!this.admin)fail('NOT_FOUND',404);
  const rate=routes.get(path);
  if(rate&&await this.rateGate.admit(rate,trustedPeer)!==true)fail('IAM_RATE_LIMITED',429);
  const q=body;
  switch(path){
   case '/_iam/r1/enroll/challenge':
    if(!exact(q,['purpose','iid','product']))break;
    return this.enrollment.issue(q);
   case '/_iam/r1/enroll/complete':{
    if(!exact(q,['challengeId','idToken','spki','signature','secret'],['attestation']))break;
    const r=await this.enrollment.complete(q);return {...this.response(r.session),familyId:r.familyId};
   }
   case '/_iam/r1/resume/challenge':
    if(!exact(q,['familyId','secret']))break;
    return this.resume.issue(q);
   case '/_iam/r1/resume/complete':
    if(!exact(q,['familyId','challengeId','secret','signature']))break;
    return this.response(await this.resume.consume(q));
   case '/_iam/r1/session/logout':
    if(!exact(q,[]))break;
    return this.trustLogout(this.codec.verify(bearer));
   case '/_iam/r1/admin/lookup':
    if(!exact(q,['by','value']))break;
    return this.admin.lookup(this.codec.verify(bearer),q);
   case '/_iam/r1/admin/stepup':
    if(!exact(q,['operation','request']))break;
    return this.admin.issue(this.codec.verify(bearer),q);
   case '/_iam/r1/admin/mutate':
    if(!exact(q,['operation','request','proof']))break;
    return this.admin.mutate(this.codec.verify(bearer),q);
   case '/_iam/r1/catalog/head':
    if(!exact(q,['scope'],['acceptSchemaVersion']))break;
    if(Object.hasOwn(q,'acceptSchemaVersion')&&q.acceptSchemaVersion!==2)fail('UNSUPPORTED_SNAPSHOT_VERSION',422);
    return {source:'authoritative-sql',head:await this.catalog.read(this.codec.verify(bearer),q)};
   case '/_iam/r1/catalog/snapshot':
    if(!exact(q,['scope','snapshotId'],['acceptSchemaVersion'])||typeof q.snapshotId!=='string')break;
    if(Object.hasOwn(q,'acceptSchemaVersion')&&q.acceptSchemaVersion!==2)fail('UNSUPPORTED_SNAPSHOT_VERSION',422);
    return {source:'authoritative-sql',snapshot:await this.catalog.read(this.codec.verify(bearer),q)};
  }
  fail('IAM_REQUEST_INVALID',422);
 }
 response(s){
  // Token issued only after the actual repository transaction commits.
  // No resume secret, Google token or key material is returned or logged.
  return {token:this.codec.issue(s),uid:s.uid,installationId:s.iid,product:s.product,expiresAt:s.expiresAt*1000};
 }
}
