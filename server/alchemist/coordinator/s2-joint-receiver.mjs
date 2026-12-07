export function createS2JointReceiver({contract:c,createExchange,adapter,iam,verifier,profile,namespace,trust,clockSec}){
  // Synthetic only. Trusted dependencies are configured internally; no ingress,
  // transport, signer, credential issuance, provider effect, or fallback.
  const fail=k=>{throw Error(k)},check=(v,k)=>{if(!v)fail(k)},copy=x=>JSON.parse(JSON.stringify(x));
  const D=c.digest,same=(a,b)=>D(a)===D(b),nat=x=>Number.isSafeInteger(x)&&x>=0,pos=x=>nat(x)&&x>0;
  const id=x=>typeof x==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x);
  const hex=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
  const num=x=>typeof x==="string"&&/^[1-9][0-9]{0,19}$/.test(x);
  const p=copy(adapter.profile(profile)),profileDigest=D(p);
  check(verifier?.wire?.version===2&&typeof iam?.verifyMarkerAuthorization==="function"&&id(namespace)&&typeof clockSec==="function","JOINT_CONFIG");
  const reducer=(messageProof,closure)=>createExchange({contract:c,adapter,profile:p,ports:{evidence:{
    verifyMessage:m=>messageProof&&same(m,messageProof.message)?messageProof.proof:null,
    verifySyntheticClosure:(m,ack)=>closure&&same(m,messageProof.message)&&closure.ackDigest===D(ack)?closure:null
  }}});
  const validateBusiness=s=>reducer(null,null).validate(s);
  function validateRead(r){
    check(r?.kind==="CURRENT"&&id(r.proofRef)&&r.anchor?.namespace===namespace&&id(r.anchor.anchorRef)&&r.anchor.stateDigest===D(r.state)&&r.anchor.revision===r.state.revision&&r.metadataDigest===D(r.metadata),"JOINT_STATE_UNKNOWN");
    validateBusiness(r.state);
    const m=r.metadata,a=m.admission;
    check(nat(m.revision)&&pos(m.nextFence)&&m.floor&&Array.isArray(m.challenges)&&Array.isArray(m.messages)&&Array.isArray(m.permits)&&Array.isArray(m.receipts)&&Array.isArray(m.markerIds)&&m.challenges.length<=128&&m.messages.length<=64&&m.permits.length<=128&&m.receipts.length<=64&&m.markerIds.length<=16&&new Set(m.challenges).size===m.challenges.length&&m.challenges.every(hex)&&new Set(m.messages.map(x=>x.key)).size===m.messages.length&&new Set(m.permits.map(x=>x.id)).size===m.permits.length&&new Set(m.receipts.map(x=>x.ref)).size===m.receipts.length&&new Set(m.markerIds).size===m.markerIds.length,"JOINT_METADATA");
    for(const x of m.messages)check(m.permits.some(y=>y.id===x.permitId&&y.key===x.key)&&m.receipts.some(y=>y.ref===x.receiptRef)&&hex(x.envelopeDigest),"JOINT_REPLAY_INDEX");
    if(!a)check(r.state.revision===0&&m.pending===null&&m.domainHeld===false&&m.closure===null,"JOINT_MISSING_ADMISSION");
    else{
      check(r.state.revision>=1&&a.profileDigest===profileDigest&&a.testId===p.testId&&a.requestId===r.state.exchange.requestId&&a.nonce===r.state.exchange.nonce&&pos(a.receiverFence)&&a.receiverFence<m.nextFence&&id(a.ackRef)&&same(a.ackReceipt,r.state.exchange.ack)&&m.receipts.some(x=>x.ref===a.ackRef&&same(x.value,a.ackReceipt)),"JOINT_ADMISSION_BINDING");
      if(r.state.revision===1)check(m.domainHeld===true&&a.finalReceipt===null&&a.finalRef===null&&m.closure===null,"JOINT_DOMAIN_HELD");
      else check(m.domainHeld===false&&m.pending===null&&m.closure&&id(a.finalRef)&&same(a.finalReceipt,r.state.exchange.final)&&m.receipts.some(x=>x.ref===a.finalRef&&same(x.value,a.finalReceipt)),"JOINT_FINAL_BINDING");
      if(m.pending)check(m.domainHeld&&m.pending.domainHeld===true&&m.pending.ackRef===a.ackRef&&m.pending.ackDigest===D(a.ackReceipt)&&m.pending.receiverFence===a.receiverFence&&same(m.pending.providerRun,a.providerRun)&&m.markerLink&&m.markerLink.evidence&&m.markerLink.evidenceDigest===D(m.markerLink.evidence)&&m.markerLink.authorizationId===m.markerLink.evidence.markerPacket.value.authorizationId&&m.markerLink.proofRef===m.pending.fenceClosureRef&&m.markerLink.evidence.fencePacket.value.fenceClosureRef===m.pending.fenceClosureRef&&m.markerIds.includes(m.markerLink.authorizationId),"JOINT_PENDING_BINDING");
    }
    return r;
  }
  function full(raw,authority,current){
    check(raw&&Object.keys(raw).length===3&&["envelopePacket","payload","permitPacket"].every(k=>Object.hasOwn(raw,k)),"JOINT_PACKET_FIELDS");
    return {...copy(raw),registryPacket:authority.registryPacket,checkpoint:current.checkpoint};
  }
  function matchesAdmission(v,a){
    return a&&v.binding.profileDigest===a.profileDigest&&v.testId===a.testId&&v.requestId===a.requestId&&v.operationId===a.operationId&&v.intentFingerprint===a.intentFingerprint&&v.nonce===a.nonce&&v.receiverFence===a.receiverFence;
  }
  async function provider(tx,v,current){
    const binding={profileDigest,repositoryId:p.repositoryId,workflowId:p.workflowId,workflowRef:p.workflowRef,workflowSha:p.workflowSha,sourceSha:p.sourceSha,ref:p.gitRef,jobRef:p.jobRef,envelopeDigest:v.envelopeDigest,payloadDigest:v.payloadDigest,requestId:v.requestId,operationId:v.operationId,testId:v.testId,receiverFence:v.receiverFence,challenge:current.challenge};
    const proof=await tx.verifyProviderBinding(copy(binding));
    const r=proof?.providerRun;
    check(proof?.status==="VERIFIED_PROVIDER_BINDING"&&proof.bindingDigest===D(binding)&&id(proof.proofRef)&&nat(proof.expiresAt)&&clockSec()<proof.expiresAt&&r&&r.workflowId===p.workflowId&&[r.workflowId,r.runId,r.jobId].every(num)&&pos(r.runAttempt)&&Object.keys(r).length===4,"JOINT_PROVIDER_REQUIRED");
    return {run:copy(r),proofRef:proof.proofRef,expiresAt:proof.expiresAt};
  }
  function deterministicPlan(before,project,closure,planTime,now){
    check(nat(planTime)&&planTime<=now&&planTime>=before.state.lastAt,"JOINT_PLAN_TIME");
    let staged=copy(before.state);
    const store={read:()=>copy(staged),compareAndSwap:(rev,next)=>{check(rev===staged.revision,"JOINT_PLAN_CAS");staged=copy(next);return true}};
    const result=reducer(project,closure).apply(store,project.message,planTime);
    check(!result.duplicate&&staged.revision===before.state.revision+1,"JOINT_PLAN_DUPLICATE");
    return {state:staged,receipt:result.receipt,transition:{namespace,expectedAnchor:copy(before.anchor),nextRevision:staged.revision,nextDigest:D(staged)}};
  }
  function ref(kind,value){return kind+"-"+D(value)}
  async function execute(backend,command){
    check(typeof backend?.transaction==="function"&&["MESSAGE","CLOSURE_PENDING"].includes(command?.kind),"JOINT_COMMAND");
    return backend.transaction(async tx=>{
      const before=validateRead(await tx.readVerifiedState(namespace)),m=copy(before.metadata),now=clockSec();
      const authority=await tx.readCurrentAuthority();
      check(authority&&same(authority.floor,m.floor),"JOINT_FLOOR_UNKNOWN");
      const current=iam.currentForTransaction({...authority,...trust,now});
      check(current.head.namespace===m.floor.namespace&&!m.challenges.includes(current.challenge),"JOINT_CHALLENGE_REPLAY");
      const packet=full(command.messagePacket,authority,current),project=iam.verifyGasMessage({verifier,profile:p,packet}),v=project.verified;
      check(v.wireVersion===2&&v.status==="VERIFIED_NOT_ADMITTED","JOINT_WIRE");
      const secArgs={current,usedChallenges:m.challenges,messageIndex:new Map(m.messages.map(x=>[x.key,x])),permitIndex:new Map(m.permits.map(x=>[x.id,x.key])),verified:v};
      let sec=iam.securityAdvance(secArgs),nextState=copy(before.state),result,receiptRef,providerProof=null,markerAuth=null,markerEvidence=null,closure=null,pair=null;
      let expiresAt=sec.expiresAt;
      check(!m.markerIds.includes(v.permitId),"JOINT_MARKER_ID_COLLISION");
      if(command.kind==="CLOSURE_PENDING"){
        check(v.messageType==="TEST_FINAL"&&!sec.duplicateReceiptRef&&!command.transitionPacket&&!m.pending&&before.state.revision===1&&m.domainHeld&&matchesAdmission(v,m.admission)&&m.admission.providerRun,"JOINT_MARKER_STATE");
        providerProof=await provider(tx,v,current);
        check(same(providerProof.run,m.admission.providerRun),"JOINT_PROVIDER_CONFLICT");
        const binding={namespace,expectedAnchor:before.anchor,expectedMetadataDigest:before.metadataDigest,authorityHeadDigest:D(current.head),challenge:current.challenge,envelopeDigest:v.envelopeDigest,messagePermitId:v.permitId,ackRef:m.admission.ackRef,ackDigest:D(m.admission.ackReceipt),receiverFence:m.admission.receiverFence,providerRun:providerProof.run};
        // Trusted backend supplies raw signed evidence and independent gate observation.
        // Never accept a precomputed ALLOW projection or transport-supplied gate.
        const raw=await tx.readMarkerEvidence(copy(binding));
        check(raw?.markerPacket&&raw.fencePacket&&raw.fenceObservation,"JOINT_MARKER_AUTH_REQUIRED");
        markerEvidence={binding:copy(binding),markerPacket:copy(raw.markerPacket),fencePacket:copy(raw.fencePacket),fenceObservation:copy(raw.fenceObservation),authority:copy(authority),messagePacket:copy(command.messagePacket),admission:copy(m.admission),verifiedAt:clockSec()};
        markerAuth=iam.verifyMarkerAuthorization({...markerEvidence,trust,verifier,profile:p,now:markerEvidence.verifiedAt});
        check(markerEvidence.markerPacket.value.approvalRef===packet.permitPacket.value.approvalRef,"JOINT_MARKER_APPROVAL_SCOPE");
        check(markerAuth?.status==="VERIFIED_MARKER_AUTHORIZATION"&&markerAuth.bindingDigest===D(binding)&&id(markerAuth.authorizationId)&&markerAuth.authorizationId!==v.permitId&&!m.markerIds.includes(markerAuth.authorizationId)&&!m.permits.some(x=>x.id===markerAuth.authorizationId)&&id(markerAuth.fenceClosureRef)&&markerAuth.noEffectOccurred===true&&markerAuth.noFurtherEffect===true&&markerAuth.receiverFenceClosed===true&&nat(markerAuth.expiresAt)&&clockSec()<markerAuth.expiresAt,"JOINT_MARKER_AUTH_REQUIRED");
        m.pending={kind:"CLOSURE_PENDING",profileDigest,operationId:v.operationId,receiverFence:m.admission.receiverFence,ackRef:m.admission.ackRef,ackDigest:D(m.admission.ackReceipt),fenceClosureRef:markerAuth.fenceClosureRef,domainHeld:true,providerRun:copy(providerProof.run)};
        m.markerLink={envelopeDigest:v.envelopeDigest,authorizationId:markerAuth.authorizationId,proofRef:markerAuth.fenceClosureRef,evidenceDigest:D(markerEvidence),evidence:copy(markerEvidence),providerProof:copy(providerProof)};
        m.markerIds.push(markerAuth.authorizationId);
        expiresAt=Math.min(expiresAt,markerAuth.expiresAt,providerProof.expiresAt);
        result={kind:"CLOSURE_PENDING_COMMITTED",pending:copy(m.pending),domainHeld:true,providerMutation:false};
      }else if(sec.duplicateReceiptRef){
        check(!command.transitionPacket,"JOINT_DUPLICATE_TRANSITION");
        if(["TEST_ACK","TEST_FINAL"].includes(v.messageType)){
          providerProof=await provider(tx,v,current);check(same(providerProof.run,m.admission.providerRun),"JOINT_PROVIDER_CONFLICT");expiresAt=Math.min(expiresAt,providerProof.expiresAt);
        }
        const stored=m.receipts.find(x=>x.ref===sec.duplicateReceiptRef);check(stored,"JOINT_RECEIPT_MISSING");
        result={kind:"DUPLICATE_COMMITTED_RECEIPT",receiptRef:stored.ref,value:copy(stored.value),providerMutation:false};
      }else{
        let value;
        if(v.messageType==="TEST_ACK"){
          check(!command.transitionPacket&&m.admission&&before.state.revision>=1,"JOINT_ACK_STATE");
          const a=iam.verifyCommittedAck({verifier,profile:p,packet,admission:m.admission});
          providerProof=await provider(tx,v,current);
          if(m.admission.providerRun)check(same(m.admission.providerRun,providerProof.run),"JOINT_PROVIDER_CONFLICT");
          m.admission.providerRun=copy(providerProof.run);expiresAt=Math.min(expiresAt,providerProof.expiresAt);
          value={kind:"ACK_VERIFIED",ackRef:a.ackRef,ackDigest:a.ackDigest};
        }else if(v.messageType==="TEST_STATUS"){
          check(!command.transitionPacket,"JOINT_STATUS_MUTATION");
          value=iam.statusReadPlan({verifier,profile:p,packet,businessAnchor:before.anchor,admission:m.admission}).snapshot;
        }else if(["TEST_HELLO","TEST_FINAL"].includes(v.messageType)){
          check(command.transitionPacket,"JOINT_TRANSITION_REQUIRED");
          if(v.messageType==="TEST_HELLO")check(!m.admission&&before.state.revision===0&&m.domainHeld===false,"JOINT_ALREADY_ADMITTED");
          else{
            check(before.state.revision===1&&m.domainHeld&&m.pending&&m.markerLink?.envelopeDigest===v.envelopeDigest&&matchesAdmission(v,m.admission),"JOINT_CLOSURE_PENDING_REQUIRED");
            providerProof=await provider(tx,v,current);check(same(providerProof.run,m.admission.providerRun),"JOINT_PROVIDER_CONFLICT");
            // Marker evidence is historical after its commit, not a fresh permit.
            // Recheck the independently current irreversible gate before FINAL.
            const gate=await tx.readClosedFence(copy(m.pending),copy(m.markerLink.evidence.fenceObservation));
            check(gate&&same(gate,m.markerLink.evidence.fenceObservation)&&gate.domainHeld===true&&gate.state==="IRREVERSIBLY_CLOSED"&&gate.effectCount===0,"JOINT_CLOSED_FENCE_REQUIRED");
            closure=iam.verifyFinalClosure({closurePacket:command.closurePacket,...trust,registry:authority.registryPacket.value,currentHead:current.head,verifiedFinal:v,finalMessage:project.message,admission:m.admission,anchor:before.anchor,pending:m.pending,now:clockSec()});
            check(closure.status==="CLOSURE_VERIFIED_NOT_COMMITTED"&&closure.envelopeDigest===v.envelopeDigest,"JOINT_CLOSURE_REQUIRED");
            expiresAt=Math.min(expiresAt,closure.expiresAt,providerProof.expiresAt);
          }
          check(command.planTime>=packet.envelopePacket.value.issuedAt&&command.planTime>=packet.permitPacket.value.issuedAt,"JOINT_PLAN_TIME");
          const plan=deterministicPlan(before,project,closure,command.planTime,now);
          pair=iam.verifyMutationPair({verifier,profile:p,messagePacket:packet,transitionPacket:full(command.transitionPacket,authority,current),transition:plan.transition,anchor:before.anchor,nextState:plan.state,planTime:command.planTime});
          check(!m.markerIds.includes(pair.guard.proofRef),"JOINT_MARKER_ID_COLLISION");
          sec=iam.securityAdvance({...secArgs,transitionPermitId:pair.guard.proofRef});
          expiresAt=Math.min(expiresAt,pair.expiresAt);
          nextState=plan.state;value=plan.receipt;
          receiptRef=ref("receipt",{profileDigest,receipt:value});
          if(v.messageType==="TEST_HELLO"){
            check(Number.isSafeInteger(m.nextFence+1),"JOINT_FENCE_CAPACITY");
            m.admission={profileDigest,testId:v.testId,requestId:v.requestId,operationId:v.operationId,intentFingerprint:v.intentFingerprint,nonce:v.nonce,receiverFence:m.nextFence++,ackRef:receiptRef,ackReceipt:copy(value),providerRun:null,finalRef:null,finalReceipt:null};m.domainHeld=true;
          }else{
            m.admission.finalRef=receiptRef;m.admission.finalReceipt=copy(value);
            m.closure={pending:copy(m.pending),markerLink:copy(m.markerLink),proof:copy(command.closurePacket),proofRef:closure.proofRef,authorityHeadDigest:D(current.head)};
            m.pending=null;m.markerLink=null;m.domainHeld=false;
          }
        }else fail("JOINT_MESSAGE_TYPE");
        receiptRef=receiptRef??ref("receipt",{profileDigest,key:sec.messageKey,value});
        check(!m.receipts.some(x=>x.ref===receiptRef),"JOINT_RECEIPT_CONFLICT");
        m.receipts.push({ref:receiptRef,value:copy(value)});
        m.messages.push({key:sec.messageKey,envelopeDigest:v.envelopeDigest,permitId:v.permitId,receiptRef});
        m.permits.push({id:v.permitId,key:sec.messageKey});
        if(sec.transitionPermitId)m.permits.push({id:sec.transitionPermitId,key:sec.messageKey});
        result={kind:"COMMITTED_RECEIPT",receiptRef,value:copy(value),providerMutation:false};
      }
      // Preserve room for final proof and replay bookkeeping. No truncation.
      m.floor=copy(current.head);m.challenges.push(sec.consumeChallenge);m.revision++;
      check(m.challenges.length+(m.domainHeld?3:0)<=128&&m.messages.length+(m.domainHeld?2:0)<=64&&m.permits.length+(m.domainHeld?3:0)<=128&&m.receipts.length+(m.domainHeld?2:0)<=64&&m.markerIds.length<=16,"JOINT_CAPACITY");
      check(clockSec()<expiresAt,"JOINT_EXPIRED_BEFORE_COMMIT");
      const request={namespace,expectedAnchor:before.anchor,expectedMetadataDigest:before.metadataDigest,expectedAuthorityHeadDigest:D(current.head),expectedFloorDigest:D(before.metadata.floor),challenge:current.challenge,nextRevision:nextState.revision,nextDigest:D(nextState),nextMetadataDigest:D(m),expiresAt,mode:command.kind,planTime:pair?command.planTime:null,actionDigest:v.envelopeDigest,messagePermitId:v.permitId,transitionPermitId:sec.transitionPermitId,markerAuthorizationId:markerAuth?.authorizationId??null,markerEvidenceDigest:markerEvidence?D(markerEvidence):null,providerProofRef:providerProof?.proofRef??null,closureProofRef:closure?.proofRef??null};
      // Backend must independently recheck all current guards, exact authorized
      // transition, evidence and global uniqueness in ONE serialization boundary.
      // No response on ambiguous commit or failed readback.
      const evidence={messagePacket:copy(command.messagePacket),transitionPacket:pair?copy(command.transitionPacket):null,currentProof:copy(authority.currentProof),registryPacket:copy(authority.registryPacket),retired:copy(authority.retired),closurePacket:closure?copy(command.closurePacket):null,markerEvidence:markerEvidence?copy(markerEvidence):null};
      const committed=await tx.commitGuarded({request,requestDigest:D(request),nextState:copy(nextState),nextMetadata:copy(m),evidence,verified:v,pair,markerAuth,closure,providerProof});
      check(committed?.kind==="COMMITTED"&&committed.requestDigest===D(request)&&id(committed.proofRef),"JOINT_COMMIT_UNKNOWN");
      const actual=validateRead(await tx.readVerifiedState(namespace));
      check(actual.anchor.revision===nextState.revision&&actual.anchor.stateDigest===D(nextState)&&actual.metadataDigest===D(m)&&same(actual.metadata,m)&&same(actual.state,nextState)&&(nextState.revision===before.state.revision?same(actual.anchor,before.anchor):actual.anchor.anchorRef!==before.anchor.anchorRef),"JOINT_READBACK_UNKNOWN");
      return result;
    });
  }
  return {execute};
}
