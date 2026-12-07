// GAS7-IAM-02 controlled composition only. No ingress, provider IO, key issuance or effect.
// The exact IAM Witness v2 constructor is injected from the tested checkout.
const fail=k=>{throw Error(k)},check=(v,k)=>{if(!v)fail(k)},copy=structuredClone;
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const nat=x=>Number.isSafeInteger(x)&&x>=0;
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x);
const sections=['authority','security','business','evidence','history'];
export function createS2StateTree({contract:c,leaves,namespace}){
 const D=c.digest,same=(a,b)=>D(a)===D(b);
 check(id(namespace)&&typeof leaves?.put==='function'&&typeof leaves?.get==='function','S2T_CONFIG');
 function bounded(x){const s=c.canonical(x);check(new TextEncoder().encode(s).length<=131072,'S2T_BYTES');return D(x)}
 function put(x){const d=bounded(x);leaves.put(d,copy(x));check(bounded(leaves.get(d))===d,'S2T_STAGE');return d}
 function get(d){check(hex(d),'S2T_DIGEST');const x=leaves.get(d);check(x!==undefined&&bounded(x)===d,'S2T_LEAF');return copy(x)}
 function pack(values){const m={};for(const k of Object.keys(values).sort())m[k]=put(values[k]);return put(m)}
 function unpack(d){const m=get(d);check(m&&typeof m==='object'&&!Array.isArray(m),'S2T_SECTION');return Object.fromEntries(Object.entries(m).map(([k,v])=>[k,get(v)]))}
 function head(root){check(exact(root,['version','namespace','revision',...sections])&&root.version===1&&root.namespace===namespace&&nat(root.revision)&&sections.every(k=>hex(root[k])),'S2T_ROOT');const digest=bounded(root);return {namespace,revision:root.revision,digest,ref:'state-'+digest}}
 function open(root){
  const h=head(root),authority=unpack(root.authority),security=get(root.security),business=get(root.business),evidence=unpack(root.evidence),history=get(root.history);
  check(exact(business,['anchor','state'])&&business.anchor.namespace===namespace&&id(business.anchor.anchorRef)&&business.anchor.revision===business.state.revision&&business.anchor.stateDigest===D(business.state)&&security&&nat(security.revision),'S2T_STATE');
  check(exact(history,['previous','previousReceiptDigest','kind','requestDigest','authorizationDigest']),'S2T_HISTORY');
  if(h.revision===0)check(history.previous===null&&history.previousReceiptDigest===null&&history.kind==='GENESIS'&&history.requestDigest===null&&history.authorizationDigest===null,'S2T_GENESIS');
  else check(history.previous?.namespace===namespace&&history.previous.revision===h.revision-1&&hex(history.previous.digest)&&history.previous.ref==='state-'+history.previous.digest&&hex(history.requestDigest)&&hex(history.authorizationDigest)&&(history.previous.revision===0?history.previousReceiptDigest===null:hex(history.previousReceiptDigest)),'S2T_HISTORY');
  return {head:h,authority,security,business,evidence,history};
 }
 function make({revision,authority,security,business,evidence,history}){
  const root={version:1,namespace,revision,authority:pack(authority),security:put(security),business:put(business),evidence:pack(evidence),history:put(history)};
  open(root);return root;
 }
 return Object.freeze({make,open,head,bounded,same});
}
export function createS2WitnessBackend({mode,contract:c,namespace,profileExpiresAt,clock,tree,backend,witness,store,verifyObservation,createWitnessJournalV2,authorizePrepare,authorizeCommit,authorizeCancel,authorizeRecovery,verifyCommitted,nextBusinessAnchor}){
 check(mode==='CONTROLLED_SYNTHETIC'&&nat(profileExpiresAt)&&[clock,verifyObservation,createWitnessJournalV2,authorizePrepare,authorizeCommit,authorizeCancel,authorizeRecovery,verifyCommitted,nextBusinessAnchor].every(f=>typeof f==='function'),'S2WB_CONFIG');
 const D=c.digest,same=tree.same;
 async function readCurrent(){
  const o=await store.readCurrent();
  check(exact(o,['head','state','receipt']),'S2WB_OBSERVATION');
  const decoded=tree.open(o.state);
  check(same(decoded.head,o.head)&&await verifyObservation(copy(o),decoded)===true,'S2WB_PROVENANCE');
  return copy(o);
 }
 const journal=createWitnessJournalV2({witness,store:{readCurrent,commitClaimed:x=>store.commitClaimed(x),cancelClaimed:x=>store.cancelClaimed(x)},clock,authorizePrepare,authorizeCommit,authorizeCancel,authorizeRecovery,verifyCommitted});
 async function ready(){
  const a=await journal.observe(),o=await readCurrent(),b=await journal.observe();
  check(same(a,b)&&same(a.head,o.head)&&(!a.lastResolution?o.receipt===null:a.lastResolution.receiptDigest===D(o.receipt)),'S2WB_READY_CHANGED');
  return {observation:o,decoded:tree.open(o.state),resolution:a};
 }
 async function transaction(fn){
  return backend.transaction(async tx=>{
   let before=null,authority=null,provider=null,marker=null,gate=null;
   const guarded={
    readVerifiedState:async ns=>{
     check(ns===namespace,'S2WB_NAMESPACE');
     const r=await ready(),raw=await tx.readVerifiedState(ns),d=r.decoded;
     check(raw?.kind==='CURRENT'&&same(raw.state,d.business.state)&&same(raw.anchor,d.business.anchor)&&same(raw.metadata,d.security)&&raw.metadataDigest===D(d.security),'S2WB_STATE_MISMATCH');
     before=r;return copy(raw);
    },
    readCurrentAuthority:async()=>{check(before!==null,'S2WB_PRESTATE');authority=copy(await tx.readCurrentAuthority());return copy(authority)},
    verifyProviderBinding:async binding=>{const proof=await tx.verifyProviderBinding(binding);provider=copy({binding,proof});return proof},
    readMarkerEvidence:async binding=>{const evidence=await tx.readMarkerEvidence(binding);marker=copy({binding,evidence});return evidence},
    readClosedFence:async(...args)=>{gate=copy(await tx.readClosedFence(...args));return copy(gate)},
    commitGuarded:async x=>{
     check(before&&authority,'S2WB_PRESTATE');
     const prior=before.observation,old=before.decoded,r=x.request,v=x.verified;
     check(r.namespace===namespace&&x.requestDigest===D(r)&&same(r.expectedAnchor,old.business.anchor)&&r.expectedMetadataDigest===D(old.security)&&r.expectedFloorDigest===D(old.security.floor)&&r.expectedAuthorityHeadDigest===D(authority.latestHead)&&r.challenge===authority.challenge.value&&r.nextDigest===D(x.nextState)&&r.nextMetadataDigest===D(x.nextMetadata)&&r.nextRevision===x.nextState.revision&&x.nextMetadata.revision===old.security.revision+1&&v.envelopeDigest===r.actionDigest,'S2WB_GUARD');
     const duplicate=old.security.messages.some(m=>m.envelopeDigest===v.envelopeDigest);
     const kind=r.mode==='CLOSURE_PENDING'?'MARKER':duplicate?'DUPLICATE':({TEST_HELLO:'HELLO',TEST_ACK:'ACK',TEST_FINAL:'FINAL',TEST_STATUS:'STATUS'})[v.messageType];
     check(['HELLO','ACK','MARKER','FINAL','STATUS','DUPLICATE'].includes(kind)&&id(v.operationId),'S2WB_KIND');
     const changesBusiness=kind==='HELLO'||kind==='FINAL';
     check(x.nextState.revision===old.business.state.revision+(changesBusiness?1:0)&&(changesBusiness||same(x.nextState,old.business.state)),'S2WB_BUSINESS');
     const anchor=changesBusiness?nextBusinessAnchor(copy(old.business.anchor),copy(x.nextState)):old.business.anchor;
     check(anchor.namespace===namespace&&anchor.revision===x.nextState.revision&&anchor.stateDigest===D(x.nextState)&&(!changesBusiness||anchor.anchorRef!==old.business.anchor.anchorRef),'S2WB_ANCHOR');
     const expiresAt=Math.min(r.expiresAt,profileExpiresAt,authority.challenge.expiresAt,authority.currentProof.value.expiresAt,authority.registryPacket.value.expiresAt);
     check(nat(expiresAt)&&clock()<expiresAt,'S2WB_EXPIRED');
     const evidence={...copy(x.evidence),request:copy(r),challenge:copy(authority.challenge),provider,marker,gate,markerProjection:x.markerAuth??null};
     // The section digest binds the exact persisted evidence, not a caller verdict.
     const authorityData=copy(authority);
     const historyBase={previous:prior.head,previousReceiptDigest:prior.receipt===null?null:D(prior.receipt),kind,requestDigest:x.requestDigest};
     const draft=tree.make({revision:prior.head.revision+1,authority:authorityData,security:x.nextMetadata,business:{anchor,state:x.nextState},evidence,history:{...historyBase,authorizationDigest:'0'.repeat(64)}});
     const authorizationDigest=D({version:1,kind,requestDigest:x.requestDigest,evidenceDigest:draft.evidence,expiresAt});
     const root=tree.make({revision:draft.revision,authority:authorityData,security:x.nextMetadata,business:{anchor,state:x.nextState},evidence,history:{...historyBase,authorizationDigest}});
     const plan={version:2,namespace,operationId:v.operationId,kind,previous:prior.head,next:tree.head(root),requestDigest:x.requestDigest,authorizationDigest,expiresAt};
     const prepared=await journal.start(plan,root);
     await journal.commitPrepared(prepared.intent,root);
     const done=await journal.finish(prepared.intent);
     const actual=await ready();
     check(done.resolution.outcome==='COMMITTED'&&same(actual.observation.head,plan.next)&&actual.observation.receipt.intent===prepared.intent&&actual.observation.receipt.requestDigest===x.requestDigest,'S2WB_COMMIT_UNKNOWN');
     return {kind:'COMMITTED',requestDigest:x.requestDigest,proofRef:'receipt-'+D(actual.observation.receipt)};
    }
   };
   return fn(guarded);
  });
 }
 // Recovery is internal only; separate trusted authorizer and witness port must
 // enforce the recovery authorization at publication, even when finish passes null TTL.
 async function finishPending(intent,options){const r=await journal.finish(intent,options);await ready();return r}
 async function cancelRead(intent,{authorization,expiresAt}){
  const w=await witness.readCurrent(),o=await readCurrent();
  check(w.phase==='PENDING'&&w.intent===intent&&['STATUS','DUPLICATE'].includes(w.plan.kind)&&same(w.plan.previous,o.head)&&nat(expiresAt)&&clock()<expiresAt,'S2WB_CANCEL');
  const d=tree.open(o.state),authorizationDigest=D(authorization);
  const root=tree.make({revision:o.head.revision+1,authority:d.authority,security:d.security,business:d.business,evidence:{...d.evidence,cancellationAuthorization:copy(authorization)},history:{previous:o.head,previousReceiptDigest:o.receipt===null?null:D(o.receipt),kind:'CANCELLED_READ',requestDigest:w.plan.requestDigest,authorizationDigest}});
  const plan={version:2,intent,next:tree.head(root),authorizationDigest,expiresAt};
  await journal.cancelRead(intent,plan,root);
  return finishPending(intent);
 }
 return Object.freeze({transaction,inspectPending:()=>journal.inspectPending(),finishPending,cancelRead,observe:()=>journal.observe()});
}
