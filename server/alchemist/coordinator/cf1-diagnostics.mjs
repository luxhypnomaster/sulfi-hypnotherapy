export function createCf1Diagnostics(contract){
  // Meaning of PASS/FAIL is defined per named check; only verified probes are input.
  const checks=["planned-clear","sleep-clear","control-path","executor-ready","provider-ready","app-ready","data-ready","release-compatible","security-ready","conflict-clear"];
  function classify(probes,{targetRef,now,notBefore=0}){
    const map=new Map();
    for(const p of probes){contract.probe(p);if(p.targetRef!==targetRef||p.observedAt<notBefore||p.observedAt>now||p.validUntil<=now)continue;if(map.has(p.probeId))throw Error("DUPLICATE_PROBE");map.set(p.probeId,p)}
    const status=k=>map.get(k)?.status??"UNKNOWN";
    const result=(classification,scenarioCode)=>({classification,scenarioCode,evidenceRefs:[...map.values()].map(x=>x.evidenceRef).sort(),coverage:checks.filter(k=>map.has(k)&&["PASS","FAIL"].includes(status(k))).length,required:checks.length});
    if(status("planned-clear")==="FAIL")return result("PLANNED_WORK","PLANNED_WORK");
    if(status("sleep-clear")==="FAIL")return result("INCONCLUSIVE","EXPECTED_SLEEP");
    if(status("control-path")==="FAIL")return result("INCONCLUSIVE","CONTROL_PATH_FAILURE");
    if(status("executor-ready")==="FAIL")return result("INCONCLUSIVE","EXECUTOR_UNAVAILABLE");
    if(status("provider-ready")==="FAIL")return result("CONFIRMED_OTHER_ACTION","PROVIDER_FAULT");
    if(status("data-ready")==="FAIL")return result("CONFIRMED_OTHER_ACTION","DATA_OR_SCHEMA_FAULT");
    if(checks.every(k=>status(k)==="PASS"))return result("HEALTHY","HEALTHY");
    if(status("app-ready")==="FAIL"&&checks.filter(k=>k!=="app-ready").every(k=>status(k)==="PASS"))return result("CONFIRMED_REDEPLOY_SAFE","APPLICATION_FAULT_SAFE_REDEPLOY");
    return result("INCONCLUSIVE","INCONCLUSIVE");
  }
  return {classify,requiredChecks:[...checks]};
}
