// Controlled-only deployment state machine. Production adapter/credentials and
// owner approval are deliberately absent. Never create a Script or deployment.
import {createHash} from 'node:crypto';
const fail=code=>{throw Error(code);};
const hex=(s,n)=>typeof s==='string'&&s.length===n&&/^[a-f0-9]+$/.test(s);
const id=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(s);
const version=n=>Number.isSafeInteger(n)&&n>0;
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
function manifest(files){const m=files.find(f=>f.name==='appsscript'&&f.type==='JSON');if(!m)fail('MANIFEST_REQUIRED');return JSON.parse(m.source);}
export function sourceFingerprint(files){
  if(!Array.isArray(files)||files.length<1)fail('SOURCE_INVALID');
  const seen=new Set(),normalized=files.map(f=>{
    if(!f||!id(f.name)||seen.has(f.name)||!['SERVER_JS','JSON','HTML'].includes(f.type)||typeof f.source!=='string')fail('SOURCE_INVALID');
    seen.add(f.name);
    return {name:f.name,type:f.type,source:f.type==='JSON'?canonical(JSON.parse(f.source)):f.source};
  }).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}
function securityProfile(files){const m=manifest(files);return JSON.stringify(canonical({oauthScopes:m.oauthScopes||[],webapp:m.webapp,dependencies:m.dependencies||{},executionApi:m.executionApi||null}));}
// The actual adapter must obtain independent current evidence; booleans are not
// authentication. It must provide exclusive deployment control (including old
// triggers and other operators), protect rollback material and redact evidence.
export async function deployDormant(api,{candidate,pinnedTarget,approval}){
  const a=approval,c=candidate,t=pinnedTarget;
  if(!a||a.approved!==true||!c||c.profile!=='gas7-dormant-v1'||!hex(c.sourceSha,40)||a.sourceSha!==c.sourceSha||!t||!id(t.scriptId)||a.scriptId!==t.scriptId||!id(a.deploymentId)||!version(a.previousVersion)||!hex(a.previousHeadHash,64)||!hex(a.previousVersionHash,64)||!hex(a.candidateHash,64)||!id(a.rollbackRef))fail('EXACT_APPROVAL_REQUIRED');
  const fingerprint=sourceFingerprint(c.files);
  if(fingerprint!==a.candidateHash||c.files.length!==3||!['CoordinatorBundle','CoordinatorDormant','appsscript'].every(n=>c.files.some(f=>f.name===n)))fail('CANDIDATE_MISMATCH');
  const sid=t.scriptId,did=a.deploymentId,description='gas7-dormant:'+c.sourceSha+':'+fingerprint;
  const inspect=await api.inspect(sid,did);
  if(inspect.scriptId!==sid||inspect.deploymentId!==did||inspect.ownerVerified!==true||inspect.privateVerified!==true||inspect.triggerInventoryVerified!==true||inspect.triggersSafe!==true||inspect.exclusiveWriterVerified!==true||inspect.rollbackVerified!==true||inspect.rollbackRef!==a.rollbackRef)fail('PREFLIGHT_BLOCKED');
  const old=await api.readVersionFiles(sid,a.previousVersion);
  if(sourceFingerprint(old)!==a.previousVersionHash||securityProfile(old)!==securityProfile(c.files))fail('PREVIOUS_VERSION_OR_SCOPE_MISMATCH');
  let head=await api.readHeadFiles(sid),headHash=sourceFingerprint(head);
  if(headHash!==a.previousHeadHash&&headHash!==fingerprint)fail('HEAD_CHANGED');
  if(securityProfile(head)!==securityProfile(c.files))fail('SCOPE_CHANGE_NOT_APPROVED');
  const getMatching=async()=>{
    const list=await api.versions(sid),matching=list.filter(v=>v.description===description);
    if(matching.length>1)fail('AMBIGUOUS_VERSION');
    if(!matching.length)return null;
    const n=matching[0].versionNumber;
    if(!version(n)||sourceFingerprint(await api.readVersionFiles(sid,n))!==fingerprint)fail('VERSION_READBACK_MISMATCH');
    return n;
  };
  let targetVersion=await getMatching(),dep=await api.readDeployment(sid,did);
  function checkDeployment(d){
    if(d.id!==did||d.executeAs!=='USER_DEPLOYING'||d.access!=='ANYONE_ANONYMOUS'||(d.versionNumber!==a.previousVersion&&d.versionNumber!==targetVersion))fail('DEPLOYMENT_CHANGED');
  }
  checkDeployment(dep);
  if(dep.versionNumber===targetVersion&&headHash!==fingerprint)fail('DEPLOYED_HEAD_CONFLICT');
  await api.checkpoint({stage:'PREFLIGHT_VERIFIED',sourceSha:c.sourceSha,previousVersion:a.previousVersion,rollbackRef:a.rollbackRef});
  if(headHash!==fingerprint){
    // No implicit retry of uncertain mutation; a new invocation must read back.
    if(sourceFingerprint(await api.readHeadFiles(sid))!==a.previousHeadHash)fail('HEAD_CHANGED');
    checkDeployment(await api.readDeployment(sid,did));
    await api.pushExistingSource(sid,c.files);
    headHash=sourceFingerprint(await api.readHeadFiles(sid));
    if(headHash!==fingerprint)fail('SOURCE_READBACK_MISMATCH');
  }
  await api.checkpoint({stage:'SOURCE_VERIFIED',sourceSha:c.sourceSha});
  if(targetVersion===null){
    targetVersion=await api.createVersion(sid,description);
    if(!version(targetVersion)||sourceFingerprint(await api.readVersionFiles(sid,targetVersion))!==fingerprint)fail('VERSION_READBACK_MISMATCH');
    if(await getMatching()!==targetVersion)fail('VERSION_IDENTITY_MISMATCH');
  }
  await api.checkpoint({stage:'VERSION_VERIFIED',version:targetVersion});
  if(sourceFingerprint(await api.readHeadFiles(sid))!==fingerprint)fail('HEAD_CHANGED');
  dep=await api.readDeployment(sid,did);checkDeployment(dep);
  if(dep.versionNumber!==targetVersion){
    await api.updateExistingDeployment(sid,did,targetVersion,description);
  }
  dep=await api.readDeployment(sid,did);checkDeployment(dep);
  if(dep.versionNumber!==targetVersion||sourceFingerprint(await api.readVersionFiles(sid,targetVersion))!==fingerprint)fail('DEPLOYMENT_READBACK_MISMATCH');
  await api.checkpoint({stage:'DEPLOYMENT_VERIFIED',version:targetVersion});
  // Adapter derives endpoint from verified deployment, not user-supplied URL.
  const h=await api.health(sid,did);
  if(h.ok!==true||h.service!=='GAS7'||h.mode!=='DORMANT'||h.sourceSha!==c.sourceSha||h.operational!==false)fail('DORMANT_HEALTH_FAILED');
  const denied=await api.probeMutation(sid,did);
  if(denied.ok!==false||denied.code!=='DORMANT_DENIED')fail('DORMANT_DENIAL_FAILED');
  const result={stage:'DORMANT_VERIFIED',sourceSha:c.sourceSha,version:targetVersion,operational:false};
  await api.checkpoint(result);return result;
}

// Existing-project GAS7 MVP installation. OWNER/ACL and exact current target
// are verified by the trusted adapter. No GAS6 rollback route or unrelated
// runtime attestations required. No project/deployment/account/trigger creation.
// CI serialization and repeated readbacks detect conflicts; not an external CAS.
export async function deployMvp(api,{candidate,pinnedTarget,approval}){
 const a=approval,c=candidate,t=pinnedTarget;
 if(!a||!c||c.profile!=='gas7-mvp-v1'||!hex(c.sourceSha,40)||a.sourceSha!==c.sourceSha||
   !t||!id(t.scriptId)||a.scriptId!==t.scriptId||!id(a.deploymentId)||!version(a.previousVersion)||
   !hex(a.previousHeadHash,64)||(a.previousVersionHash!==undefined&&!hex(a.previousVersionHash,64))||
   !hex(a.candidateHash,64))fail('MVP_EXACT_APPROVAL_REQUIRED');
 const fingerprint=sourceFingerprint(c.files);
 if(fingerprint!==a.candidateHash||!['CoordinatorMvpBundle','RsaVendor','GoogleJwt','Router','InitialConfig','appsscript'].every(n=>c.files.some(f=>f.name===n)))
   fail('MVP_CANDIDATE_MISMATCH');
 const sid=t.scriptId,did=a.deploymentId,description='gas7-mvp:'+c.sourceSha+':'+fingerprint;
 const inspected=await api.inspect(sid,did);
 if(inspected.scriptId!==sid||inspected.deploymentId!==did||inspected.ownerVerified!==true||inspected.privateVerified!==true)
   fail('MVP_EXISTING_TARGET_UNVERIFIED');
 const old=await api.readVersionFiles(sid,a.previousVersion);
 if((a.previousVersionHash!==undefined&&sourceFingerprint(old)!==a.previousVersionHash)||
   securityProfile(old)!==securityProfile(c.files))fail('MVP_PREVIOUS_VERSION_OR_SCOPE_MISMATCH');
 // Only the intended GAS7 overlay and its existing authenticated
 // initialization path may differ. The manifest and unrelated source stay
 // byte-for-byte stable. Verify the generated non-secret config separately.
 const allowed=new Set(['CoordinatorMvpBundle','RsaVendor','GoogleJwt','Router','Bootstrap','InitialConfig']);
 function configOf(files){
  const f=files.find(x=>x.name==='InitialConfig'&&x.type==='SERVER_JS');
  const match=/^var AlchemistInitialConfig=(\{[^\r\n]*\});\s*$/.exec(f?.source||'');
  try{return match?JSON.parse(match[1]):null;}catch{return null;}
 }
 const previousConfig=configOf(old),candidateConfig=configOf(c.files);
 const fields=['fullSourceVerified','ownerSubject','ownerEmail','ciAudience','androidWebAudience','projectFolderId'];
 const configure=candidateConfig?.gas7ProvisioningDigest!==null;
 if(!previousConfig||!candidateConfig||candidateConfig.fullSourceVerified!==true||
    !fields.every(k=>previousConfig[k]===candidateConfig[k])||
    candidateConfig.sourceSha!==c.sourceSha||
    (configure?(!hex(candidateConfig.gas7ProvisioningDigest,64)||typeof api.initialize!=='function'):api.initialize!==undefined)||
    Object.keys(candidateConfig).sort().join(',')!==[...fields,'sourceSha','gas7ProvisioningDigest'].sort().join(','))
   fail('MVP_PROVISION_CONFIG_REQUIRED');
 const stable=files=>sourceFingerprint(files.filter(f=>!allowed.has(f.name)));
 if(stable(old)!==stable(c.files))fail('MVP_UNRELATED_LIVE_SOURCE_CHANGED');
 const oldHead=await api.readHeadFiles(sid),headHash=sourceFingerprint(oldHead);
 if(headHash!==a.previousHeadHash&&headHash!==fingerprint)fail('MVP_HEAD_CHANGED');
 if(securityProfile(oldHead)!==securityProfile(c.files))fail('MVP_SCOPE_CHANGE_NOT_APPROVED');
 if(stable(oldHead)!==stable(c.files))fail('MVP_UNRELATED_HEAD_SOURCE_CHANGED');
 const findVersion=async()=>{
  const matches=(await api.versions(sid)).filter(v=>v.description===description);
  if(matches.length>1)fail('MVP_VERSION_AMBIGUOUS');
  if(!matches.length)return null;
  const n=matches[0].versionNumber;
  if(!version(n)||sourceFingerprint(await api.readVersionFiles(sid,n))!==fingerprint)fail('MVP_VERSION_READBACK_MISMATCH');
  return n;
 };
 let n=await findVersion();
 const checkDep=d=>{
  if(d.id!==did||d.executeAs!=='USER_DEPLOYING'||d.access!=='ANYONE_ANONYMOUS'||
     (d.versionNumber!==a.previousVersion&&d.versionNumber!==n))fail('MVP_DEPLOYMENT_CHANGED');
 };
 checkDep(await api.readDeployment(sid,did));
 if(headHash!==fingerprint&&(await api.readDeployment(sid,did)).versionNumber===n)
   fail('MVP_DEPLOYED_HEAD_CONFLICT');
 await api.checkpoint({stage:'MVP_PREVIOUS_VERSION_VERIFIED',sourceSha:c.sourceSha,previousVersion:a.previousVersion});
 if(headHash!==fingerprint){
  if(sourceFingerprint(await api.readHeadFiles(sid))!==a.previousHeadHash)fail('MVP_HEAD_CHANGED');
  checkDep(await api.readDeployment(sid,did));
  if(sourceFingerprint(await api.readHeadFiles(sid))!==a.previousHeadHash)fail('MVP_HEAD_CHANGED');
  await api.pushExistingSource(sid,c.files);
  if(sourceFingerprint(await api.readHeadFiles(sid))!==fingerprint)fail('MVP_SOURCE_READBACK_MISMATCH');
 }
 await api.checkpoint({stage:'MVP_SOURCE_VERIFIED',sourceSha:c.sourceSha});
 if(n===null){
  checkDep(await api.readDeployment(sid,did));
  if(sourceFingerprint(await api.readHeadFiles(sid))!==fingerprint)fail('MVP_HEAD_CHANGED');
  n=await api.createVersion(sid,description);
  if(!version(n)||sourceFingerprint(await api.readVersionFiles(sid,n))!==fingerprint||await findVersion()!==n)
   fail('MVP_VERSION_READBACK_MISMATCH');
 }
 await api.checkpoint({stage:'MVP_VERSION_VERIFIED',version:n});
 if(sourceFingerprint(await api.readHeadFiles(sid))!==fingerprint)fail('MVP_HEAD_CHANGED');
 let d=await api.readDeployment(sid,did);checkDep(d);
 if(d.versionNumber!==n){
  if(sourceFingerprint(await api.readHeadFiles(sid))!==fingerprint)fail('MVP_HEAD_CHANGED');
  await api.updateExistingDeployment(sid,did,n,description);
 }
 d=await api.readDeployment(sid,did);checkDep(d);
 if(d.versionNumber!==n||sourceFingerprint(await api.readVersionFiles(sid,n))!==fingerprint||
    sourceFingerprint(await api.readHeadFiles(sid))!==fingerprint)fail('MVP_DEPLOYMENT_READBACK_MISMATCH');
 const installed={sourceSha:c.sourceSha,version:n,deploymentId:did,endpoint:d.endpoint,
   previousVersion:a.previousVersion,operational:false};
 await api.checkpoint({...installed,stage:'MVP_SOURCE_DEPLOYED_UNVERIFIED_RUNTIME',
   configuration:{state:configure?'PENDING':'UNCONFIGURED'}});
 const h=await api.health(sid,did);
 if(h?.ok!==true||h.status!==200||h.result?.gas7SourceSha!==c.sourceSha||
   h.result?.gas7Mode!=='MVP_MANUAL_CANDIDATE')fail('MVP_SOURCE_HEALTH_UNKNOWN');
 // No plan: source is installed, not operational. Null digest denies
 // existing provisioning and private runtime until an approved plan is pinned.
 if(!configure){
  const result={...installed,stage:'MVP_SOURCE_INSTALLED_UNCONFIGURED',configuration:{state:'UNCONFIGURED'}};
  await api.checkpoint(result);return result;
 }
 // Only a real approved plan enables the existing authenticated initializer.
 // Only an explicitly approved initial-install adapter may bootstrap OWNER.
 // No queue/P22 initialization or ordinary deployment genesis.
 const setup=await api.initialize(sid,did,n);
 if(setup?.state!=='CONFIGURED'||setup.sourceSha!==c.sourceSha||setup.profilePresent!==true||
    setup.noncePresent!==true||!['UNINITIALIZED','ACTIVE'].includes(setup.registryState))
  fail('MVP_PROVISION_READBACK_REQUIRED');
 if(a.initializeOwner===true&&(setup.registryState!=='ACTIVE'||!['CREATED','ALREADY_ACTIVE'].includes(setup.genesis)))
  fail('MVP_GENESIS_READBACK_REQUIRED');
 d=await api.readDeployment(sid,did);checkDep(d);
 if(d.versionNumber!==n)fail('MVP_DEPLOYMENT_CHANGED');
 const result={stage:'MVP_CONFIGURED_UNVERIFIED_RUNTIME',sourceSha:c.sourceSha,version:n,deploymentId:did,
   endpoint:d.endpoint,previousVersion:a.previousVersion,operational:false,
   configuration:{state:'CONFIGURED',...(setup.commissioningMode===undefined?{}:{commissioningMode:setup.commissioningMode}),registryState:setup.registryState,profilePresent:true,noncePresent:true,
    bootstrapPresent:setup.bootstrapPresent===true,...(a.initializeOwner===true?{genesis:setup.genesis}:{}),providerReadPresent:setup.providerReadPresent===true,
    providerWritePresent:setup.providerWritePresent===true}};
 await api.checkpoint(result);return result;
}
