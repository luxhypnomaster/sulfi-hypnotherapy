export function createS2WireReceiver({contract:c,profile,clockSec,provider}){
  // Internal consumer of IAM verified binding only. No ingress, crypto,
  // signer, effect executor or fallback. Backend transaction is a trusted port.
  const fail=k=>{throw Error(k)},check=(ok,k)=>{if(!ok)fail(k)},copy=x=>JSON.parse(JSON.stringify(x));
  const id=x=>typeof x==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x);
  const hex=(x,n)=>typeof x==="string"&&x.length===n&&/^[a-f0-9]+$/.test(x);
  const pos=x=>Number.isSafeInteger(x)&&x>0;
  const exact=(v,ks)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
  const p=copy(profile);
  check(exact(p,["testId","requestId","operationId","intentFingerprint","binding","coordinatorEpoch","localFence","principals","approvalRef"])&&[p.testId,p.requestId,p.operationId,p.approvalRef].every(id)&&hex(p.intentFingerprint,64)&&pos(p.coordinatorEpoch)&&pos(p.localFence)&&p.binding?.scope?.environment==="synthetic-i1"&&exact(p.principals,["TEST_HELLO","TEST_ACK","TEST_FINAL","TEST_STATUS"])&&Object.values(p.principals).every(id)&&p.principals.TEST_HELLO!==p.principals.TEST_FINAL,"S2C_PROFILE");
  const profileDigest=c.digest(p);
  function emptyFixture(){return {version:1,profileDigest,revision:0,nextFence:1,exchange:null,replay:[]}}
  function validate(s){
    check(exact(s,["version","profileDigest","revision","nextFence","exchange","replay"])&&s.version===1&&s.profileDigest===profileDigest&&Number.isSafeInteger(s.revision)&&s.revision>=0&&pos(s.nextFence)&&Array.isArray(s.replay)&&s.replay.length<=64,"S2C_STATE");
    const keys=new Set(),permits=new Set();
    for(const r of s.replay){
      check(exact(r,["principal","messageId","permitId","envelopeDigest","receiptRef","messageType","receiverFence","statusSnapshot"])&&[r.principal,r.messageId,r.permitId,r.receiptRef].every(id)&&hex(r.envelopeDigest,64)&&Object.hasOwn(p.principals,r.messageType)&&r.principal===p.principals[r.messageType]&&pos(r.receiverFence),"S2C_REPLAY_STATE");
      check(r.messageType==="TEST_STATUS"?r.statusSnapshot&&["HELLO_RESERVED","ACK_RECORDED","FINAL_RECORDED"].includes(r.statusSnapshot.phase)&&id(r.statusSnapshot.helloRef):r.statusSnapshot===null,"S2C_STATUS_SNAPSHOT");
      const key=r.principal+":"+r.messageId;check(!keys.has(key)&&!permits.has(r.permitId),"S2C_REPLAY_STATE");keys.add(key);permits.add(r.permitId);
    }
    check(s.revision===s.replay.length,"S2C_REVISION");
    if(s.exchange===null)check(s.revision===0&&s.nextFence===1,"S2C_NO_GENESIS");
    else{
      const x=s.exchange;check(exact(x,["receiverFence","phase","helloRef","ackRef","finalRef","providerRun"])&&pos(x.receiverFence)&&s.nextFence===x.receiverFence+1&&["HELLO_RESERVED","ACK_RECORDED","FINAL_RECORDED"].includes(x.phase)&&id(x.helloRef),"S2C_EXCHANGE");
      check(s.replay.every(r=>r.receiverFence===x.receiverFence)&&s.replay.filter(r=>r.messageType==="TEST_HELLO"&&r.receiptRef===x.helloRef).length===1,"S2C_EXCHANGE");
      check(x.phase==="HELLO_RESERVED"?x.ackRef===null&&x.finalRef===null:id(x.ackRef)&&s.replay.filter(r=>r.messageType==="TEST_ACK"&&r.receiptRef===x.ackRef).length===1,"S2C_EXCHANGE");
      check(x.phase==="FINAL_RECORDED"?id(x.finalRef)&&s.replay.filter(r=>r.messageType==="TEST_FINAL"&&r.receiptRef===x.finalRef).length===1:x.finalRef===null,"S2C_EXCHANGE");
      check(x.phase==="HELLO_RESERVED"?x.providerRun===null:exact(x.providerRun,["workflowId","runId","runAttempt","jobId"])&&[x.providerRun.workflowId,x.providerRun.runId,x.providerRun.jobId].every(v=>typeof v==="string"&&/^[1-9][0-9]{0,19}$/.test(v))&&pos(x.providerRun.runAttempt),"S2C_PROVIDER_STATE");
    }return s;
  }
  function verifyBinding(v,now){
    check(v?.status==="VERIFIED_NOT_ADMITTED"&&v.environment==="synthetic-i1"&&v.purpose==="SYNTHETIC_I1"&&Object.hasOwn(p.principals,v.messageType)&&v.principal===p.principals[v.messageType]&&v.testId===p.testId&&v.requestId===p.requestId&&v.operationId===p.operationId&&v.intentFingerprint===p.intentFingerprint&&v.coordinatorEpoch===p.coordinatorEpoch&&v.localFence===p.localFence&&v.approvalRef===p.approvalRef&&c.digest(v.binding)===c.digest(p.binding)&&[v.principal,v.messageId,v.permitId,v.authorityRevisionRef].every(id)&&hex(v.envelopeDigest,64)&&hex(v.registryDigest,64)&&pos(v.authorityEpoch)&&Number.isSafeInteger(now)&&pos(v.expiresAt)&&now<v.expiresAt,"S2C_BINDING");
    check(v.messageType==="TEST_HELLO"?v.receiverFence===null&&v.evidenceRef===null:pos(v.receiverFence)&&id(v.evidenceRef),"S2C_FENCE");
  }
  async function reserve(tx,v){
    const now=clockSec();verifyBinding(v,now);
    // readVerifiedState must prove independent current head, not an archived copy.
    const read=await tx.readVerifiedState(profileDigest);
    check(read?.kind==="CURRENT"&&id(read.anchorRef)&&read.stateDigest===c.digest(read.state),"S2C_STATE_UNKNOWN");
    const s=validate(read.state),old=s.replay.find(r=>r.principal===v.principal&&r.messageId===v.messageId);
    let run=null,providerProofRef=null;
    if(v.messageType==="TEST_ACK"||v.messageType==="TEST_FINAL"){
      check(provider&&typeof tx.verifyProviderBinding==="function","S2C_PROVIDER_REQUIRED");
      const proof=await tx.verifyProviderBinding(v);
      const projection=provider.callback(v,proof,clockSec());
      run={workflowId:projection.workflowId,runId:projection.runId,runAttempt:projection.runAttempt,jobId:projection.jobId};providerProofRef=projection.proofRef;
      if(s.exchange?.providerRun)check(c.digest(s.exchange.providerRun)===c.digest(run),"S2C_PROVIDER_RUN_CONFLICT");
    }
    if(old){
      check(old.envelopeDigest===v.envelopeDigest&&old.permitId===v.permitId,"S2C_MESSAGE_CONFLICT");
      return {status:"DUPLICATE",envelopeDigest:old.envelopeDigest,receiptRef:old.receiptRef};
    }
    check(!s.replay.some(r=>r.permitId===v.permitId),"S2C_PERMIT_REPLAY");
    // Keep two slots reserved for ACK/FINAL while the exchange is open.
    check(s.replay.length<64&&(v.messageType!=="TEST_STATUS"||s.exchange?.phase==="FINAL_RECORDED"||s.replay.length<62),"S2C_CAPACITY");
    const next=copy(s),x=next.exchange;
    let fence;
    if(v.messageType==="TEST_HELLO"){
      check(x===null,"S2C_ALREADY_RESERVED");fence=next.nextFence++;
    }else{
      check(x&&v.receiverFence===x.receiverFence,"S2C_STALE_FENCE");fence=x.receiverFence;
      if(v.messageType==="TEST_ACK")check(x.phase==="HELLO_RESERVED"&&v.evidenceRef===x.helloRef,"S2C_ACK_REQUIRED");
      if(v.messageType==="TEST_FINAL"){
        check(x.phase==="ACK_RECORDED"&&v.evidenceRef===x.ackRef,"S2C_FINAL_ORDER");
        const close=await tx.verifySyntheticClosure(v,copy(x));
        check(close?.envelopeDigest===v.envelopeDigest&&close.receiverFence===fence&&close.evidenceRef===x.ackRef&&close.noEffectOccurred===true&&close.noFurtherEffect===true&&close.receiverFenceClosed===true&&id(close.proofRef),"S2C_CLOSURE_REQUIRED");
      }
      if(v.messageType==="TEST_STATUS")check([x.helloRef,x.ackRef,x.finalRef].includes(v.evidenceRef),"S2C_STATUS_REF");
    }
    const receiptRef="s2r-"+c.digest({profileDigest,principal:v.principal,messageId:v.messageId,permitId:v.permitId,envelopeDigest:v.envelopeDigest,receiverFence:fence});
    if(v.messageType==="TEST_HELLO")next.exchange={receiverFence:fence,phase:"HELLO_RESERVED",helloRef:receiptRef,ackRef:null,finalRef:null,providerRun:null};
    if(v.messageType==="TEST_ACK"){x.phase="ACK_RECORDED";x.ackRef=receiptRef;x.providerRun=run;}
    if(v.messageType==="TEST_FINAL"){x.phase="FINAL_RECORDED";x.finalRef=receiptRef;}
    const statusSnapshot=v.messageType==="TEST_STATUS"?copy(x):null;
    next.replay.push({principal:v.principal,messageId:v.messageId,permitId:v.permitId,envelopeDigest:v.envelopeDigest,receiptRef,messageType:v.messageType,receiverFence:fence,statusSnapshot});
    next.revision++;validate(next);
    // Real backend MUST atomically check latest authority, expiry, exact
    // permitted transition, independent anchor, uniqueness across namespaces,
    // and commit receipts. Not merely an equality test against caller input.
    const request={profileDigest,expectedAnchorRef:read.anchorRef,expectedDigest:read.stateDigest,nextDigest:c.digest(next),authorityEpoch:v.authorityEpoch,authorityRevisionRef:v.authorityRevisionRef,registryDigest:v.registryDigest,expiresAt:v.expiresAt,envelopeDigest:v.envelopeDigest,permitId:v.permitId,principal:v.principal,messageId:v.messageId};
    const result=await tx.commitGuarded({request,requestDigest:c.digest(request),verifiedBinding:v,providerProofRef,nextState:next});
    check(result?.kind==="COMMITTED"&&result.requestDigest===c.digest(request)&&result.stateDigest===request.nextDigest&&id(result.proofRef),"S2C_COMMIT_UNKNOWN");
    const actual=await tx.readVerifiedState(profileDigest);
    check(actual?.kind==="CURRENT"&&actual.stateDigest===request.nextDigest&&c.digest(validate(actual.state))===request.nextDigest,"S2C_READBACK_UNKNOWN");
    return {status:"RESERVED",envelopeDigest:v.envelopeDigest,receiptRef};
  }
  function port(backend){
    check(typeof backend?.transaction==="function","S2C_BACKEND_REQUIRED");
    return {transaction:fn=>backend.transaction(async tx=>fn({currentAuthority:()=>tx.currentAuthority(),reserve:v=>reserve(tx,v)}))};
  }
  // Resolve the exact immutable status receipt, not a mutable "latest" view.
  // Caller must supply fresh verified TEST_STATUS; the backend MUST authorize
  // the read in the current transaction, including principal and receipt binding.
  async function resolveStatus(tx,v,receiptRef){
    verifyBinding(v,clockSec());check(v.messageType==="TEST_STATUS"&&id(receiptRef),"S2C_STATUS_REQUIRED");
    const read=await tx.readVerifiedState(profileDigest);
    check(read?.kind==="CURRENT"&&id(read.anchorRef)&&read.stateDigest===c.digest(read.state),"S2C_STATE_UNKNOWN");
    const s=validate(read.state),r=s.replay.find(r=>r.receiptRef===receiptRef);
    check(r&&r.messageType==="TEST_STATUS"&&r.principal===v.principal&&r.messageId===v.messageId&&r.permitId===v.permitId&&r.envelopeDigest===v.envelopeDigest,"S2C_STATUS_BINDING");
    const q={profileDigest,anchorRef:read.anchorRef,receiptRef,envelopeDigest:v.envelopeDigest,permitId:v.permitId,authorityEpoch:v.authorityEpoch,authorityRevisionRef:v.authorityRevisionRef,registryDigest:v.registryDigest,expiresAt:v.expiresAt};
    const proof=await tx.verifyStatusRead(q,v);
    check(proof?.decision==="ALLOW"&&proof.queryDigest===c.digest(q)&&id(proof.proofRef)&&clockSec()<v.expiresAt,"S2C_STATUS_READ_DENIED");
    return {kind:"CONTROLLED_STATUS_RECEIPT",receiptRef,snapshot:copy(r.statusSnapshot),providerMutation:false};
  }
  return {emptyFixture,validate,port,resolveStatus};
}
