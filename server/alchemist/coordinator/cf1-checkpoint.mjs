export function createCf1Checkpoint({contract,journal,validate,sha256}){
  const copy=x=>JSON.parse(JSON.stringify(x)),fail=c=>{throw Error(c)},nat=x=>Number.isSafeInteger(x)&&x>=0;
  function snapshotDigest(state){const raw=JSON.stringify(state);if(raw.length>256000)fail("CHECKPOINT_CAPACITY");const h=sha256(raw);if(!/^[a-f0-9]{64}$/.test(h))fail("CHECKPOINT_DIGEST");return h}
  function make(state,now){
    validate(state);if(!nat(now)||now<state.lastAt)fail("CHECKPOINT_CLOCK");
    const head=journal.verify(state.journal),header={version:1,coordinatorEpoch:state.coordinatorEpoch,revision:state.revision,sequence:head.sequence,journalHash:head.hash,snapshotDigest:snapshotDigest(state),createdAt:now};
    return {header,headerDigest:contract.digest(header),state:copy(state)};
  }
  function verify(checkpoint,independentPort){
    if(!checkpoint?.header||!checkpoint.state)fail("CHECKPOINT_MISSING");
    const expected=make(checkpoint.state,checkpoint.header.createdAt);
    if(contract.digest(checkpoint.header)!==expected.headerDigest||checkpoint.headerDigest!==expected.headerDigest)fail("CHECKPOINT_TAMPER");
    const current=independentPort?.readVerifiedCurrentCheckpoint?.(expected.header.coordinatorEpoch);
    if(!current||current.headerDigest!==expected.headerDigest||current.revision!==expected.header.revision||current.sequence!==expected.header.sequence||current.journalHash!==expected.header.journalHash||current.snapshotDigest!==expected.header.snapshotDigest||typeof current.proofRef!=="string"||!current.proofRef)fail("CHECKPOINT_INDEPENDENT_PROOF_REQUIRED");
    // A verified snapshot is still not authority to execute. The caller must
    // reconcile every unresolved operation and establish a current receiver fence.
    return {kind:"QUARANTINED",state:copy(checkpoint.state),proofRef:current.proofRef,unresolved:checkpoint.state.queue.jobs.filter(x=>["PREPARED","CLAIMED","DISPATCHED","UNKNOWN"].includes(x.status)).map(x=>x.request.requestId)};
  }
  return {make,verify};
}
