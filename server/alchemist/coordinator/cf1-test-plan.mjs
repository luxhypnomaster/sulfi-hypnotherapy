export function createCf1SyntheticTestPlan(contract){
  // Planning only. Exact pins are supplied later by a separately approved S2 test.
  // No network access, token handling, provider operation or workflow trigger.
  function evaluate(p,ports,now){
    const denied=reason=>({kind:"BLOCKED",reason});
    const id=x=>typeof x==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x);
    const sha=x=>typeof x==="string"&&/^[a-f0-9]{40}$/.test(x);
    const fields=["version","purpose","environment","testId","sourceSha","workflowSha","projectRef","workflowRef","gasTestRef","machineProfileRef","expiresAt"];
    if(!p||Object.keys(p).length!==fields.length||fields.some(k=>!Object.hasOwn(p,k))||p.version!==1||p.purpose!=="SYNTHETIC_ROUNDTRIP"||p.environment!=="synthetic-test"||!sha(p.sourceSha)||!sha(p.workflowSha)||![p.testId,p.projectRef,p.workflowRef,p.gasTestRef,p.machineProfileRef].every(id)||!Number.isSafeInteger(now)||!Number.isSafeInteger(p.expiresAt)||p.expiresAt<=now)return denied("INVALID_TEST_PROFILE");
    const digest=contract.digest(p);
    for(const [name,reason] of [["ownerApproval","OWNER_APPROVAL_REQUIRED"],["machineTrust","S2_MACHINE_TRUST_REQUIRED"],["isolation","ISOLATION_PROOF_REQUIRED"],["receiver","RECEIVER_ADMISSION_REQUIRED"]]){
      const proof=ports?.[name]?.verify?.(JSON.parse(JSON.stringify(p)),now);
      if(!proof||proof.profileDigest!==digest||!id(proof.proofRef)||!Number.isSafeInteger(proof.expiresAt)||proof.expiresAt<=now)return denied(reason);
    }
    return {kind:"READY_FOR_SEPARATELY_AUTHORIZED_TEST",profileDigest:digest,scope:"SYNTHETIC_ONLY",allowedMessages:["TEST_HELLO","TEST_ACK","TEST_FINAL"],providerMutation:false};
  }
  return {evaluate};
}
