export function createS2GithubAdapter(c){
  const fail=x=>{throw Error(x)},check=(x,k)=>{if(!x)fail(k)},copy=x=>JSON.parse(JSON.stringify(x));
  const id=x=>typeof x==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x);
  const num=x=>typeof x==="string"&&/^[1-9][0-9]{0,19}$/.test(x);
  const sha=x=>typeof x==="string"&&/^[a-f0-9]{40}$/.test(x);
  const hex=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
  const nat=x=>Number.isSafeInteger(x)&&x>=0;
  const ref=x=>typeof x==="string"&&/^refs\/heads\/[A-Za-z0-9][A-Za-z0-9._/-]{0,159}$/.test(x)&&!x.includes("..")&&!x.includes("//")&&!x.endsWith("/");
  function profile(p){
    const keys=["version","purpose","environment","testId","repositoryId","installationId","workflowId","workflowRef","workflowSha","sourceSha","gitRef","jobRef","gasTestRef","machineProfileRef","expiresAt"];
    check(p&&Object.keys(p).length===keys.length&&keys.every(k=>Object.hasOwn(p,k))&&p.version===1&&p.purpose==="SYNTHETIC_ROUNDTRIP"&&p.environment==="synthetic-test"&&[p.testId,p.jobRef,p.gasTestRef,p.machineProfileRef].every(id)&&[p.repositoryId,p.installationId,p.workflowId].every(num)&&[p.workflowSha,p.sourceSha].every(sha)&&ref(p.gitRef)&&typeof p.workflowRef==="string"&&/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml@refs\/heads\/[A-Za-z0-9._/-]+$/.test(p.workflowRef)&&p.workflowRef.endsWith("@"+p.gitRef)&&nat(p.expiresAt),"S2_GITHUB_PROFILE");
    return copy(p);
  }
  function credentialPlan(p,action,now){
    p=profile(p);check(nat(now)&&p.expiresAt>now&&["READ","DISPATCH"].includes(action),"S2_GITHUB_CREDENTIAL_PLAN");
    return {kind:"CONTROLLED_CREDENTIAL_PLAN",profileDigest:c.digest(p),installationId:p.installationId,repositoryId:p.repositoryId,permissions:{actions:action==="READ"?"read":"write"},purpose:action==="READ"?"SYNTHETIC_READ":"SYNTHETIC_DISPATCH",mintOnDemand:true,maximumLifetimeSeconds:3600,repositoryWideActionsWrite:action==="DISPATCH",credentialBytes:false};
  }
  function dispatchPlan(p,{requestId,messageId,payloadDigest,nonce},verified,now){
    p=profile(p);
    check(nat(now)&&now<p.expiresAt&&[requestId,messageId,nonce].every(id)&&hex(payloadDigest),"S2_GITHUB_DISPATCH_INPUT");
    const binding={profileDigest:c.digest(p),testId:p.testId,requestId,messageId,payloadDigest,nonce};
    check(verified&&verified.decision==="ALLOW"&&verified.purpose==="SYNTHETIC_DISPATCH"&&verified.bindingDigest===c.digest(binding)&&id(verified.proofRef)&&nat(verified.expiresAt)&&verified.expiresAt>now,"S2_GITHUB_DISPATCH_PROOF");
    return {kind:"CONTROLLED_DISPATCH_PLAN",repositoryId:p.repositoryId,workflowId:p.workflowId,workflowSha:p.workflowSha,sourceSha:p.sourceSha,gitRef:p.gitRef,binding,providerMutation:false};
  }
  function dispatchResult(plan,status){
    check(plan?.kind==="CONTROLLED_DISPATCH_PLAN","S2_GITHUB_PLAN");
    // 2xx is only acknowledgement of the API, not an authenticated run or outcome.
    // No status, including 404 or timeout, authorizes a blind redispatch.
    return {kind:Number.isInteger(status)&&status>=200&&status<300?"API_ACK_UNCORRELATED":"LOOKUP_REQUIRED",testId:plan.binding.testId,requestId:plan.binding.requestId,redispatch:false};
  }
  function lookupPlan(p,requestId,run=null){
    p=profile(p);check(id(requestId),"S2_GITHUB_LOOKUP");
    if(run===null)return {kind:"CORRELATION_LOOKUP_ONLY",repositoryId:p.repositoryId,workflowId:p.workflowId,testId:p.testId,requestId};
    check(num(run.runId)&&Number.isSafeInteger(run.runAttempt)&&run.runAttempt>0,"S2_GITHUB_RUN");
    return {kind:"EXACT_RUN_LOOKUP_ONLY",repositoryId:p.repositoryId,workflowId:p.workflowId,testId:p.testId,requestId,runId:run.runId,runAttempt:run.runAttempt};
  }
  function callbackProjection(p,expected,payload,proof,now){
    p=profile(p);check(nat(now)&&now<p.expiresAt&&expected&&id(expected.requestId)&&id(expected.nonce)&&num(expected.runId)&&Number.isSafeInteger(expected.runAttempt)&&expected.runAttempt>0&&num(expected.jobId),"S2_GITHUB_CALLBACK_EXPECTED");
    // IAM A/B must verify actual OIDC/JWKS and signed payload binding;
    // these are internal verified projections, not decoded JWT claims.
    const binding={profileDigest:c.digest(p),testId:p.testId,requestId:expected.requestId,nonce:expected.nonce,payloadDigest:c.digest(payload),repositoryId:p.repositoryId,workflowId:p.workflowId,workflowRef:p.workflowRef,workflowSha:p.workflowSha,sourceSha:p.sourceSha,gitRef:p.gitRef,jobRef:p.jobRef,jobId:expected.jobId,runId:expected.runId,runAttempt:expected.runAttempt};
    check(proof&&proof.decision==="ALLOW"&&proof.purpose==="SYNTHETIC_CALLBACK"&&proof.bindingDigest===c.digest(binding)&&id(proof.proofRef)&&nat(proof.expiresAt)&&proof.expiresAt>now,"S2_GITHUB_CALLBACK_PROOF");
    return {kind:"VERIFIED_PROJECTION_CONTROLLED",binding,proofRef:proof.proofRef,payload:copy(payload)};
  }
  return {profile,credentialPlan,dispatchPlan,dispatchResult,lookupPlan,callbackProjection};
}
