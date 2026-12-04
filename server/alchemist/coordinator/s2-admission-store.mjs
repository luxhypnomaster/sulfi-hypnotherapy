export function createS2AdmissionStore({contract:c,validate,backend,namespace,guardForTransition,clock}){
  // S2-C port. A/B produces verified guard projection; backend must perform
  // one atomic current-authority + independent-anchor + CAS transaction.
  // This module does not implement that authority or backend.
  const fail=x=>{throw Error(x)},check=(x,k)=>{if(!x)fail(k)},copy=x=>JSON.parse(JSON.stringify(x));
  const id=x=>typeof x==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x);
  const hex=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
  const nat=x=>Number.isSafeInteger(x)&&x>=0;
  check(id(namespace)&&typeof validate==="function"&&typeof clock==="function","S2_STORE_CONFIG");
  function inspect(){
    const r=backend?.readVerifiedCurrent?.(namespace);
    check(r&&r.kind==="CURRENT"&&r.namespace===namespace&&id(r.proofRef)&&r.state&&r.anchor,"S2_STATE_UNKNOWN");
    const s=validate(copy(r.state)),a=r.anchor;
    check(a.namespace===namespace&&nat(a.revision)&&a.revision===s.revision&&hex(a.stateDigest)&&a.stateDigest===c.digest(s)&&id(a.anchorRef),"S2_ANCHOR_MISMATCH");
    return {state:s,anchor:copy(a)};
  }
  function read(){return inspect().state}
  function compareAndSwap(expected,next){
    const b=inspect();
    if(b.state.revision!==expected)return false;
    validate(next);check(nat(expected)&&next.revision===expected+1,"S2_CAS_REVISION");
    const now=clock();
    const transition={namespace,expectedAnchor:b.anchor,nextRevision:next.revision,nextDigest:c.digest(next)};
    const transitionDigest=c.digest(transition);
    // Verified A/B action projection must be bound to this exact transaction.
    // The backend verifies current authority + transition atomically; this is
    // not a signer or a substitute for checking authorized transition semantics.
    const guard=guardForTransition?.(copy(transition),now);
    check(guard&&guard.transitionDigest===transitionDigest&&id(guard.proofRef)&&id(guard.authorityRevisionRef)&&Number.isSafeInteger(guard.authorityEpoch)&&guard.authorityEpoch>0&&hex(guard.actionDigest)&&nat(now)&&nat(guard.expiresAt)&&guard.expiresAt>now,"S2_GUARD_REQUIRED");
    const request={...transition,guard:copy(guard)};
    const requestDigest=c.digest(request);
    const r=backend?.commitGuarded?.({...request,requestDigest,nextState:copy(next)});
    if(r?.kind==="CONFLICT")return false;
    if(r?.kind==="DENIED")fail("S2_COMMIT_DENIED");
    check(r&&r.kind==="COMMITTED"&&r.requestDigest===requestDigest&&id(r.commitProofRef)&&r.anchor?.namespace===namespace&&r.anchor.revision===next.revision&&r.anchor.stateDigest===request.nextDigest&&id(r.anchor.anchorRef),"S2_COMMIT_UNKNOWN");
    const actual=inspect();
    check(c.digest(actual.anchor)===c.digest(r.anchor)&&c.digest(actual.state)===request.nextDigest,"S2_COMMIT_READBACK_UNKNOWN");
    return true;
  }
  // No initialize, restore or implicit genesis. Recovery belongs to backup;
  // even a matching archive cannot substitute for independently current state.
  return {read,compareAndSwap,checkpoint:inspect};
}
