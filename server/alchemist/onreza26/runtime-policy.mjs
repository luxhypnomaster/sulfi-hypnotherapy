// Protocol22 runtime policy; no provider credentials, network or deployment.
export const expectedPolicy=Object.freeze({
 schemaVersion:1,profile:'protocol22-compute',engineSelector:'>=24.19.0 <25',
 minimumNode:'24.19.0',runnerNode:'24.22.3',providerNodeMajor:'24',
 providerProfile:'NODE_24',providerBuildTarget:'node-24',
 providerSelectorStatus:'SYNTAX_VERIFIED_LIVE_NOT_ATTESTED'
});
export function parseNode(value) {
 if(typeof value!=='string')return null;
 const match=/^v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.exec(value);
 if(!match)return null;
 const numbers=match.slice(1).map(Number);
 return numbers.every(Number.isSafeInteger)?numbers:null;
}
export function compatibleNode(value,minimum=expectedPolicy.minimumNode) {
 const a=parseNode(value),b=parseNode(minimum);
 if(!a||!b||a[0]!==b[0])return false;
 return a[1]>b[1]||a[1]===b[1]&&a[2]>=b[2];
}
export function checkRuntime({policy,packageEngine,lockEngine,nodeVersionFile,toml,actualNode,mode='build',providerSelector,providerActual,curated=false,nestedPackageEngine,nestedLockEngine}={}) {
 const issues=[];
 if(!policy||Object.keys(expectedPolicy).some(k=>policy[k]!==expectedPolicy[k])||
    Object.keys(policy).length!==Object.keys(expectedPolicy).length)issues.push('CONTRACT_DRIFT');
 if(packageEngine!==expectedPolicy.engineSelector)issues.push('PACKAGE_ENGINE_DRIFT');
 if(lockEngine!==packageEngine)issues.push('LOCK_ENGINE_DRIFT');
 if(curated&&(nestedPackageEngine!==packageEngine||nestedLockEngine!==lockEngine))issues.push('CURATED_ENGINE_DRIFT');
 if(nodeVersionFile!==expectedPolicy.runnerNode+'\n')issues.push('RUNNER_PIN_DRIFT');
 // Recognize only the actual deployed TOML convention. Never invent a node_version key.
 const sections=typeof toml==='string'?toml.split(/^\s*\[([^\]\r\n]+)\]\s*$/m):[];
 const indexes=sections.flatMap((s,i)=>i%2===1&&s==='deploy'?[i]:[]);
 const deploy=indexes.length===1?sections[indexes[0]+1]:'';
 const runtimes=deploy.split(/\r?\n/).filter(line=>/^\s*(?:runtime|"runtime"|'runtime')\s*=/.test(line));
 if(runtimes.length!==1||!/^\s*runtime\s*=\s*"node"\s*(?:#.*)?$/.test(runtimes[0]))issues.push('COMPUTE_RUNTIME_DRIFT');
 if(!['build','runner','provider'].includes(mode))issues.push('UNKNOWN_MODE');
 if(!compatibleNode(actualNode))issues.push('LOCAL_NODE_INCOMPATIBLE');
 if(mode==='runner'&&actualNode!==expectedPolicy.runnerNode&&actualNode!=='v'+expectedPolicy.runnerNode)issues.push('RUNNER_NODE_PIN_MISMATCH');
 if(mode==='provider'){
  if(providerSelector===undefined||providerActual===undefined)issues.push('PROVIDER_READBACK_MISSING');
  else {
   // nrz v0.55.0 node_build_target parses canonical RuntimeProfile NODE_<major>.
   // This is a local check of the observed admitted profile, not an attestation.
   if(providerSelector!==expectedPolicy.providerProfile)issues.push('PROVIDER_SELECTOR_REVIEW_REQUIRED');
   if(!compatibleNode(providerActual))issues.push('PROVIDER_NODE_INCOMPATIBLE');
  }
 }
 return {status:issues.length?'BLOCKED':'PASS',mode,issues,
  providerAdmission:'NOT_ATTESTED',policy:expectedPolicy.profile};
}
