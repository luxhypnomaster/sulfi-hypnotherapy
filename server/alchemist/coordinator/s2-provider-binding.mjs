export function createS2ProviderBinding(c){
  // Projection only: provider verified identity must be supplied by IAM/D.
  // Wire v1 has no numeric workflow/run/job IDs or nonce. Do not invent
  // signed coverage; bind them via independent provider evidence.
  function expected(v){
    if(v?.status!=="VERIFIED_NOT_ADMITTED"||v.purpose!=="SYNTHETIC_I1"||v.environment!=="synthetic-i1")throw Error("S2D_VERIFIED_REQUIRED");
    const e=v.binding.executor;
    return {envelopeDigest:v.envelopeDigest,payloadDigest:v.payloadDigest,requestId:v.requestId,operationId:v.operationId,testId:v.testId,repositoryId:e.repositoryId,workflowRef:e.workflowRef,workflowSha:e.workflowSha,sourceSha:e.sourceSha,ref:e.ref,jobRef:e.jobRef,receiverFence:v.receiverFence};
  }
  function callback(v,proof,nowSec){
    const binding=expected(v),num=x=>typeof x==="string"&&/^[1-9][0-9]{0,19}$/.test(x);
    if(!["TEST_ACK","TEST_FINAL","TEST_STATUS"].includes(v.messageType)||!Number.isSafeInteger(nowSec)||nowSec>=v.expiresAt||!proof||proof.status!=="VERIFIED_PROVIDER_BINDING"||proof.bindingDigest!==c.digest(binding)||!num(proof.workflowId)||!num(proof.runId)||!num(proof.jobId)||!Number.isSafeInteger(proof.runAttempt)||proof.runAttempt<1||!Number.isSafeInteger(proof.expiresAt)||proof.expiresAt<=nowSec||typeof proof.proofRef!=="string"||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(proof.proofRef))throw Error("S2D_PROVIDER_PROOF_REQUIRED");
    return {kind:"CONTROLLED_PROVIDER_PROJECTION",binding,workflowId:proof.workflowId,runId:proof.runId,runAttempt:proof.runAttempt,jobId:proof.jobId,proofRef:proof.proofRef,providerMutation:false};
  }
  return {expected,callback};
}
