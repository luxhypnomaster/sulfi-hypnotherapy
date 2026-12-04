/** D1-P candidate. Trusted ports require LIVE proof; no runtime wiring. */
export function createLedgerKernel({scope,genesis,objects,checkpoint,codec,verifyRecovery,maxSnapshotBytes=4*1024*1024,maxStageBytes=64*1024*1024}) {
  const err=(code)=>{throw Object.assign(new Error(code),{code});};
  const validId=x=>typeof x==="string"&&/^[A-Za-z0-9_-]{1,180}$/.test(x);
  const hash=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
  const integer=x=>Number.isSafeInteger(x)&&x>=0;
  const object=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
  const clone=x=>JSON.parse(JSON.stringify(x));
  const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const validScope=x=>object(x)&&validId(x.serverId)&&validId(x.environment)&&validId(x.epoch);
  const sameScope=x=>validScope(x)&&x.serverId===scope.serverId&&x.environment===scope.environment&&x.epoch===scope.epoch;
  const sameRef=(a,b)=>object(a)&&object(b)&&a.id===b.id&&a.sha256===b.sha256&&a.sequence===b.sequence&&sameScope(a)&&sameScope(b);
  const byteView=x=>x instanceof Uint8Array;
  if(!validScope(scope)||!object(genesis)||!validId(genesis.id)||!hash(genesis.sha256)||!objects||!checkpoint||!codec||!integer(maxSnapshotBytes)||maxSnapshotBytes<1||!integer(maxStageBytes)||maxStageBytes<1)err("LEDGER_CONFIG");
  scope={serverId:scope.serverId,environment:scope.environment,epoch:scope.epoch};
  genesis={id:genesis.id,sha256:genesis.sha256};
  const isRef=r=>object(r)&&validId(r.id)&&hash(r.sha256)&&integer(r.sequence)&&sameScope(r);
  const refOf=(n,sha256)=>({...scope,id:n.ownId,sequence:n.sequence,sha256});
  function stateCheck(state) {
    if(!object(state)||state.version!==1||!["records","blobs","commands","pins","dirty"].every(k=>object(state[k]))||!Array.isArray(state.events)||typeof state.historyKnown!=="boolean")err("LEDGER_STATE_INVALID");
    if(state.pendingUploads!==undefined&&!object(state.pendingUploads))err("LEDGER_STATE_INVALID");
    if(state.objects!==undefined&&!object(state.objects))err("LEDGER_STATE_INVALID");
  }
  function verifiedReceipt(r,stage,slot) {
    return object(r)&&validId(r.id)&&r.id!==stage.id&&r.sha256===stage.sha256&&r.bytes===stage.bytes&&r.manifestHash===slot&&r.integrityVerified===true;
  }
  function stageCheck(stages,state) {
    if(!object(stages))err("LEDGER_STAGE_INVALID");
    for(const [slot,r] of Object.entries(stages)){
      if(!hash(slot)||!object(r)||!validId(r.id)||!hash(r.sha256)||!integer(r.bytes)||r.bytes<1||r.bytes>maxStageBytes)err("LEDGER_STAGE_INVALID");
      if(state.objects?.[slot]&&!verifiedReceipt(state.objects[slot],r,slot))err("LEDGER_STAGE_RECEIPT_MISMATCH");
      if(state.objects?.[slot]&&state.pendingUploads?.[slot])err("LEDGER_STAGE_DOUBLE_STATE");
    }
    for(const [slot,p] of Object.entries(state.pendingUploads??{})){
      const r=stages[slot];
      if(!hash(slot)||!object(p)||!validId(p.id)||!r||r.id===p.id||r.sha256!==p.sha256||r.bytes!==p.bytes)err("LEDGER_PENDING_STAGE_MISMATCH");
    }
  }
  function nodeCheck(n,id) {
    if(!object(n)||n.formatVersion!==1||!sameScope(n)||n.ownId!==id||!validId(id)||!integer(n.sequence)||!validId(n.nextId)||n.nextId===id||!integer(n.writerFence)||!["GENESIS","CLAIM","SAVE","RELEASE"].includes(n.phase))err("LEDGER_NODE_INVALID");
    if(n.sequence===0){
      if(n.phase!=="GENESIS"||n.ownId!==genesis.id||n.previousId!==null||n.previousCipherHash!==null||n.claim!==null||n.writerFence!==0||n.operationId!==null)err("LEDGER_GENESIS_INVALID");
    }else{
      if(n.phase==="GENESIS"||!validId(n.previousId)||n.previousId===id||n.nextId===n.previousId||!hash(n.previousCipherHash)||!validId(n.operationId)||n.writerFence<1)err("LEDGER_CHAIN_INVALID");
      if(n.phase==="RELEASE"){if(n.claim!==null)err("LEDGER_CLAIM_INVALID");}
      else if(!object(n.claim)||n.claim.operationId!==n.operationId||n.claim.fence!==n.writerFence)err("LEDGER_CLAIM_INVALID");
    }
    stateCheck(n.state);stageCheck(n.stages,n.state);
    return n;
  }
  async function inspect(id,limit) {
    // Trusted port: fresh folder/owner/private metadata check, exact id and
    // byte readback; null ONLY for confirmed absence, never raw 404.
    const r=await objects.inspect(id,limit);
    if(r===null)return null;
    if(!object(r)||r.id!==id||r.privateVerified!==true||!byteView(r.bytes)||r.bytes.length<1||r.bytes.length>limit||!hash(r.sha256)||codec.hash(r.bytes)!==r.sha256)err("LEDGER_READBACK_INVALID");
    return {id,bytes:r.bytes,sha256:r.sha256};
  }
  async function loadHead({allowSuccessor=false}={}) {
    // Checkpoint adapter MUST be independently protected and monotonic.
    // No implicit genesis creation or trust of listings/timestamps.
    const anchor=await checkpoint.read(scope);
    if(!isRef(anchor))err("LEDGER_CHECKPOINT_REQUIRED");
    if(anchor.sequence===0&&(anchor.id!==genesis.id||anchor.sha256!==genesis.sha256))err("LEDGER_GENESIS_MISMATCH");
    const r=await inspect(anchor.id,maxSnapshotBytes);
    if(!r||r.sha256!==anchor.sha256)err("LEDGER_ANCHOR_MISSING_OR_CHANGED");
    const n=nodeCheck(codec.open(r.bytes),anchor.id);
    if(n.sequence!==anchor.sequence)err("LEDGER_ANCHOR_MISMATCH");
    // A successor after an anchor is a reconciliation case, not an
    // instruction to adopt a different writer's state or repeat a mutation.
    const successor=await inspect(n.nextId,maxSnapshotBytes);
    if(successor&&!allowSuccessor)err("LEDGER_UNANCHORED_SUCCESSOR");
    return {anchor:clone(anchor),node:clone(n),successor};
  }
  async function reserve(excluded) {
    const id=await objects.reserve();
    if(!validId(id)||excluded.includes(id))err("LEDGER_ID_ALLOCATION");
    return id;
  }
  async function writeExact(id,bytes,limit) {
    if(!byteView(bytes)||bytes.length<1||bytes.length>limit)err("LEDGER_OBJECT_LIMIT");
    const expected=codec.hash(bytes);
    if(!hash(expected))err("LEDGER_HASH_INVALID");
    // Port contract: create-only with preallocated id, no update/overwrite.
    // Any failure is reconciled by reading the SAME id, never a new slot.
    try{await objects.createOnly(id,bytes);}catch(_){/* readback decides */}
    const actual=await inspect(id,limit);
    if(!actual)err("LEDGER_WRITE_UNKNOWN");
    if(actual.sha256!==expected||actual.bytes.length!==bytes.length||actual.bytes.some((b,i)=>b!==bytes[i]))err("LEDGER_WRITE_CONFLICT");
    return {id,sha256:expected,bytes:bytes.length};
  }
  async function commit(head,{phase,claim,operationId,writerFence,state,stages}) {
    const old=head.node;
    if(!sameRef(await checkpoint.read(scope),head.anchor))err("LEDGER_STALE_WRITER");
    if(!integer(old.sequence+1))err("LEDGER_SEQUENCE_EXHAUSTED");
    if(!isRef(head.anchor)||head.anchor.id!==old.ownId||head.anchor.sequence!==old.sequence)err("LEDGER_HEAD_INVALID");
    const nextId=await reserve([old.ownId,old.nextId,old.previousId,...Object.values(stages).map(v=>v.id)]);
    const n=nodeCheck({formatVersion:1,...scope,sequence:old.sequence+1,ownId:old.nextId,previousId:old.ownId,previousCipherHash:head.anchor.sha256,nextId,writerFence,operationId,phase,claim:claim&&clone(claim),state:clone(state),stages:clone(stages)},old.nextId);
    const bytes=codec.seal(n);
    const written=await writeExact(n.ownId,bytes,maxSnapshotBytes);
    const next=refOf(n,written.sha256);
    // Exact independent compare-and-advance. Lost reply may be reconciled
    // only against the same next reference; never advance from a newer head.
    try{await checkpoint.advance(scope,head.anchor,next);}catch(_){/* readback decides */}
    const observed=await checkpoint.read(scope);
    if(!sameRef(observed,next))err("LEDGER_CHECKPOINT_UNKNOWN_OR_CONFLICT");
    return {anchor:next,node:n};
  }
  async function readOnly(action) {
    if(typeof action!=="function")err("LEDGER_ACTION_REQUIRED");
    const h=await loadHead();
    return action(clone(h.node.state),{sequence:h.anchor.sequence,claimed:h.node.claim!==null});
  }
  async function run(action,{operationId}={}) {
    if(typeof action!=="function"||!validId(operationId))err("LEDGER_OPERATION_REQUIRED");
    let h=await loadHead();
    if(h.node.claim!==null)err("BACKUP_BUSY");
    const fence=h.node.writerFence+1;
    if(!integer(fence))err("LEDGER_FENCE_EXHAUSTED");
    const claim={operationId,fence};
    h=await commit(h,{phase:"CLAIM",claim,operationId,writerFence:fence,state:h.node.state,stages:h.node.stages});
    const state=clone(h.node.state),stages=clone(h.node.stages);
    let active=true,busy=false,failed=false;
    const guarded=async(fn)=>{
      if(!active||busy||failed)err("LEDGER_TRANSACTION_CLOSED_OR_BUSY");
      busy=true;
      try{
        if(!sameRef(await checkpoint.read(scope),h.anchor))err("LEDGER_STALE_WRITER");
        return await fn();
      }catch(e){failed=true;throw e;}finally{busy=false;}
    };
    const save=()=>guarded(async()=>{
      h=await commit(h,{phase:"SAVE",claim,operationId,writerFence:fence,state,stages});
    });
    const staging={
      write:(slot,bytes)=>guarded(async()=>{
        if(!hash(slot)||!byteView(bytes)||bytes.length<1||bytes.length>maxStageBytes)err("LEDGER_STAGE_INVALID");
        if(stages[slot]){
          const existing=await inspect(stages[slot].id,maxStageBytes);
          if(!existing||existing.sha256!==stages[slot].sha256||existing.bytes.length!==bytes.length||existing.bytes.some((b,i)=>b!==bytes[i]))err("LEDGER_STAGE_CONFLICT");
          return;
        }
        const id=await reserve([h.node.ownId,h.node.nextId,h.node.previousId,...Object.values(stages).map(v=>v.id)]);
        stages[slot]=await writeExact(id,bytes,maxStageBytes);
      }),
      read:slot=>guarded(async()=>{
        if(!hash(slot)||!stages[slot])err("LEDGER_STAGE_MISSING");
        const r=stages[slot],v=await inspect(r.id,maxStageBytes);
        if(!v||v.sha256!==r.sha256||v.bytes.length!==r.bytes)err("LEDGER_STAGE_CHANGED");
        return v.bytes;
      }),
      discard:slot=>guarded(async()=>{
        // Only drop reference after a saved final receipt. Physical deletion
        // is not implemented. A pending upload must keep its exact ciphertext.
        if(!hash(slot)||!stages[slot]||state.pendingUploads?.[slot]||h.node.state.pendingUploads?.[slot]||!verifiedReceipt(h.node.state.objects?.[slot],stages[slot],slot))err("LEDGER_STAGE_STILL_REQUIRED");
        delete stages[slot];
      })
    };
    try{
      const result=await action(state,save,staging);
      if(failed||busy||!equal(state,h.node.state))err("LEDGER_UNSAVED_OR_FAILED");
      // A stage not referenced by a pending upload or saved final receipt is
      // not silently accepted as a committed archive.
      for(const slot of Object.keys(stages))if(!state.pendingUploads?.[slot]&&!state.objects?.[slot])err("LEDGER_STAGE_UNBOUND");
      active=false;
      h=await commit(h,{phase:"RELEASE",claim:null,operationId,writerFence:fence,state,stages});
      return result;
    }finally{
      active=false;
      // Any exception deliberately leaves a durable claim. No automatic
      // takeover on timeout; independent recovery/reconciliation is required.
    }
  }
  
  function successorNode(h) {
    if(!h.successor)return null;
    const n=nodeCheck(codec.open(h.successor.bytes),h.node.nextId),old=h.node;
    if(n.sequence!==old.sequence+1||n.previousId!==old.ownId||n.previousCipherHash!==h.anchor.sha256)err("LEDGER_RECOVERY_CHAIN_MISMATCH");
    if(old.claim===null){
      if(n.phase!=="CLAIM"||n.writerFence!==old.writerFence+1||!equal(n.state,old.state)||!equal(n.stages,old.stages))err("LEDGER_RECOVERY_TRANSITION_INVALID");
    }else{
      if(!["SAVE","RELEASE"].includes(n.phase)||n.operationId!==old.claim.operationId||n.writerFence!==old.writerFence)err("LEDGER_RECOVERY_TRANSITION_INVALID");
      if(n.phase==="RELEASE"&&!equal(n.state,old.state))err("LEDGER_RECOVERY_TRANSITION_INVALID");
    }
    return {node:n,ref:refOf(n,h.successor.sha256)};
  }
  async function inspectRecovery() {
    const h=await loadHead({allowSuccessor:true}),s=successorNode(h);
    // No contents, keys or provider capabilities in the recovery DTO.
    return {anchor:clone(h.anchor),claim:clone(h.node.claim),successor:s?{ref:s.ref,phase:s.node.phase,operationId:s.node.operationId,fence:s.node.writerFence}:null};
  }
  async function verifyStages(n) {
    for(const [slot,r] of Object.entries(n.stages)){
      const v=await inspect(r.id,maxStageBytes);
      if(!v||v.sha256!==r.sha256||v.bytes.length!==r.bytes)err("LEDGER_STAGE_CHANGED");
      if(n.state.objects?.[slot]&&!verifiedReceipt(n.state.objects[slot],r,slot))err("LEDGER_STAGE_RECEIPT_MISMATCH");
    }
  }
  async function reconcile({expected,successor,proof}={}) {
    // The port MUST authenticate an independent operator decision, bind the
    // exact refs/action/scope, and prove conflicting executor fenced/quiescent.
    // No caller boolean, elapsed lease, or missing response grants authority.
    if(typeof verifyRecovery!=="function")err("LEDGER_RECOVERY_AUTH_REQUIRED");
    const h=await loadHead({allowSuccessor:true});
    if(!sameRef(expected,h.anchor))err("LEDGER_RECOVERY_ANCHOR_CHANGED");
    const s=successorNode(h);
    if(!s||!sameRef(successor,s.ref))err("LEDGER_RECOVERY_SUCCESSOR_CHANGED");
    if(await inspect(s.node.nextId,maxSnapshotBytes))err("LEDGER_RECOVERY_MULTIPLE_UNANCHORED");
    const context={...scope,action:"ANCHOR_EXACT_SUCCESSOR",expected:h.anchor,successor:s.ref,operationId:s.node.operationId,fence:s.node.writerFence};
    if(await verifyRecovery(proof,clone(context))!==true)err("LEDGER_RECOVERY_AUTH_REQUIRED");
    await verifyStages(s.node);
    if(!sameRef(await checkpoint.read(scope),h.anchor))err("LEDGER_RECOVERY_ANCHOR_CHANGED");
    const observed=await inspect(s.ref.id,maxSnapshotBytes);
    if(!observed||observed.sha256!==s.ref.sha256)err("LEDGER_RECOVERY_SUCCESSOR_CHANGED");
    try{await checkpoint.advance(scope,h.anchor,s.ref);}catch(_){}
    if(!sameRef(await checkpoint.read(scope),s.ref))err("LEDGER_CHECKPOINT_UNKNOWN_OR_CONFLICT");
    // This never releases a claim or re-executes backup operations.
    return {status:"ANCHORED",ref:s.ref,claimed:s.node.claim!==null};
  }
  async function releaseInterrupted({expected,operationId,proof}={}) {
    if(typeof verifyRecovery!=="function")err("LEDGER_RECOVERY_AUTH_REQUIRED");
    const h=await loadHead();
    if(!sameRef(expected,h.anchor)||h.node.claim===null||h.node.claim.operationId!==operationId)err("LEDGER_RECOVERY_ANCHOR_CHANGED");
    const context={...scope,action:"RELEASE_INTERRUPTED",expected:h.anchor,operationId,fence:h.node.writerFence};
    if(await verifyRecovery(proof,clone(context))!==true)err("LEDGER_RECOVERY_AUTH_REQUIRED");
    await verifyStages(h.node);
    // Release preserves every committed pending upload and exact stage ref;
    // a later command may resume it via the existing idempotency record.
    const next=await commit(h,{phase:"RELEASE",claim:null,operationId,writerFence:h.node.writerFence,state:h.node.state,stages:h.node.stages});
    return {status:"RELEASED",ref:next.anchor};
  }
  return {readOnly,run,inspectRecovery,reconcile,releaseInterrupted};
}
