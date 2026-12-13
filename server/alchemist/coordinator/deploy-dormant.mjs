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

// The installer commit is distinct from an already built immutable runtime.
// Only an exact protected approval permits an old runtime pin, and that path
// cannot push source or create a version. No arbitrary checkout or SHA setter.
// The only exception to exact manifest identity is this protected transition
// from the already installed v10. Compare the entire manifest and every other
// source file, not just the security-profile subset.
const docsV10Runtime='2b3554440d9092e90db0b96ab14d31a244af7bfb';
function docsManifestDelta(old,candidate){
 const m=manifest(old),next=manifest(candidate),services=m.dependencies?.enabledAdvancedServices;
 const drive=[{userSymbol:'Drive',version:'v3',serviceId:'drive'}];
 if(JSON.stringify(canonical(services))!==JSON.stringify(canonical(drive)))return false;
 const expected=JSON.parse(JSON.stringify(m));
 expected.dependencies.enabledAdvancedServices.push({userSymbol:'Docs',version:'v1',serviceId:'docs'});
 return JSON.stringify(canonical(expected))===JSON.stringify(canonical(next));
}
export function resolveMvpInstallerPin(approval,installerSha){
 const a=approval,mode=a?.mode??'INSTALL';
 if(!a||!hex(installerSha,40)||!hex(a.sourceSha,40)||!['INSTALL','RESUME','ACTIVATE_EXISTING'].includes(mode))
  fail('MVP_INSTALLER_PIN_REQUIRED');
 const docs=a.manifestChange==='ADD_DOCS_V1';
 if(a.manifestChange!==undefined&&!docs)fail('MVP_MANIFEST_CHANGE_DENIED');
 if(docs&&(a.sourceSha!==docsV10Runtime||a.installerSha!==installerSha||a.previousVersion!==10||
    !hex(a.previousVersionHash,64)||a.previousHeadHash!==a.previousVersionHash||
    !hex(a.provisioningDigest,64)||a.initializeOwner!==true))fail('MVP_DOCS_EXACT_APPROVAL_REQUIRED');
 if(mode==='INSTALL'){
  if((!docs&&a.sourceSha!==installerSha)||a.installerSha!==undefined&&a.installerSha!==installerSha||
     a.resumeVersion!==undefined)fail('MVP_INSTALLER_PIN_MISMATCH');
 }else if(a.installerSha!==installerSha||!version(a.resumeVersion)||!version(a.previousVersion)||
   a.resumeVersion<=a.previousVersion||!hex(a.previousVersionHash,64)||!hex(a.candidateHash,64)||
   !hex(a.provisioningDigest,64)||a.initializeOwner!==true)
  fail('MVP_RESUME_EXACT_APPROVAL_REQUIRED');
 return {mode,installerSha,sourceSha:a.sourceSha};
}
// Bounded reads only. A stale expected baseline may converge; unexpected
// content/identity is a conflict, not a reason to poll or repeat a write.
export async function awaitMvpRead(read,accept,{wait=async()=>{},attempts=5,timeoutCode='MVP_READBACK_TIMEOUT'}={}){
 if(!Number.isSafeInteger(attempts)||attempts<1||attempts>5||typeof wait!=='function')fail('MVP_READ_POLICY_INVALID');
 for(let i=0;i<attempts;i++){
  let value,readOk=false;
  try{value=await read();readOk=true;}catch(e){
   if(!/^(SCRIPT_[A-Z_]+_GET_(429|50[0234])_[A-Z_]+|MVP_HEALTH_READ_UNKNOWN|GAS7_COMMISSION_READ_UNKNOWN)$/.test(e?.message||''))throw e;
  }
  if(readOk&&accept(value))return value;
  if(i+1<attempts)await wait(i+1);
 }
 fail(timeoutCode);
}
export function readInitialConfig(files){
 const entries=files.filter(f=>f.name==='InitialConfig'&&f.type==='SERVER_JS');
 const match=entries.length===1?/^var AlchemistInitialConfig=(\{[^\r\n]*\});\s*$/.exec(entries[0].source):null;
 try{return match?JSON.parse(match[1]):null;}catch{return null;}
}
// Existing-project installation/commissioning. All mutation calls are once
// per invocation and only after independently verified preconditions. On a
// lost acknowledgement the only automatic continuation is a positive readback.
// CI serialization remains required; no claim of external CAS on Apps Script.
export async function deployMvp(api,{candidate,pinnedTarget,approval,installerSha=approval?.sourceSha}){
 const a=approval,c=candidate,t=pinnedTarget;
 const pin=resolveMvpInstallerPin(a,installerSha),mode=pin.mode,fixed=mode!=='INSTALL';
 if(!c||c.profile!=='gas7-mvp-v1'||!hex(c.sourceSha,40)||pin.sourceSha!==c.sourceSha||
   !t||!id(t.scriptId)||a.scriptId!==t.scriptId||!id(a.deploymentId)||!version(a.previousVersion)||
   !hex(a.previousHeadHash,64)||(a.previousVersionHash!==undefined&&!hex(a.previousVersionHash,64))||
   !hex(a.candidateHash,64))fail('MVP_EXACT_APPROVAL_REQUIRED');
 const fingerprint=sourceFingerprint(c.files);
 if(fingerprint!==a.candidateHash||!['CoordinatorMvpBundle','RsaVendor','GoogleJwt','Router','InitialConfig','appsscript'].every(n=>c.files.some(f=>f.name===n)))
   fail('MVP_CANDIDATE_MISMATCH');
 const sid=t.scriptId,did=a.deploymentId,description='gas7-mvp:'+c.sourceSha+':'+fingerprint;
 const wait=api.readWait??(async()=>{});
 const poll=(read,accept,timeoutCode)=>awaitMvpRead(read,accept,{wait,timeoutCode});
 async function verifyTarget(){
  const v=await api.inspect(sid,did);
  if(v.scriptId!==sid||v.deploymentId!==did||v.ownerVerified!==true||v.privateVerified!==true)
   fail('MVP_EXISTING_TARGET_UNVERIFIED');
 }
 await verifyTarget();
 const old=await api.readVersionFiles(sid,a.previousVersion),docs=a.manifestChange==='ADD_DOCS_V1';
 if((a.previousVersionHash!==undefined&&sourceFingerprint(old)!==a.previousVersionHash)||
   (docs?!docsManifestDelta(old,c.files):securityProfile(old)!==securityProfile(c.files)))
  fail('MVP_PREVIOUS_VERSION_OR_SCOPE_MISMATCH');
 if(docs&&sourceFingerprint(old.filter(f=>f.name!=='appsscript'))!==
   sourceFingerprint(c.files.filter(f=>f.name!=='appsscript')))fail('MVP_DOCS_NONMANIFEST_CHANGE');
 const allowed=new Set(['CoordinatorMvpBundle','RsaVendor','GoogleJwt','Router','Bootstrap','InitialConfig']);
 const previousConfig=readInitialConfig(old),candidateConfig=readInitialConfig(c.files);
 const fields=['fullSourceVerified','ownerSubject','ownerEmail','ciAudience','androidWebAudience','projectFolderId'];
 const configure=candidateConfig?.gas7ProvisioningDigest!==null;
 if(!previousConfig||!candidateConfig||candidateConfig.fullSourceVerified!==true||
    !fields.every(k=>previousConfig[k]===candidateConfig[k])||
    candidateConfig.sourceSha!==c.sourceSha||
    (configure?(!hex(candidateConfig.gas7ProvisioningDigest,64)||typeof api.initialize!=='function'):api.initialize!==undefined)||
    (a.initializeOwner===true&&!configure)||
    (a.provisioningDigest!==undefined&&a.provisioningDigest!==candidateConfig.gas7ProvisioningDigest)||
    (fixed&&(!configure||a.provisioningDigest!==candidateConfig.gas7ProvisioningDigest))||
    Object.keys(candidateConfig).sort().join(',')!==[...fields,'sourceSha','gas7ProvisioningDigest'].sort().join(','))
   fail('MVP_PROVISION_CONFIG_REQUIRED');
 const stable=files=>sourceFingerprint(files.filter(f=>!allowed.has(f.name)));
 if(!docs&&stable(old)!==stable(c.files))fail('MVP_UNRELATED_LIVE_SOURCE_CHANGED');
 const readHead=async()=>{
  const files=await api.readHeadFiles(sid),hash=sourceFingerprint(files);
  if(hash!==a.previousHeadHash&&hash!==fingerprint)fail('MVP_HEAD_CHANGED');
  // The Docs exception has already proven the exact complete baseline and
  // candidate fingerprints. Every subsequent HEAD must equal one of them.
  if(!docs&&securityProfile(files)!==securityProfile(c.files))fail('MVP_SCOPE_CHANGE_NOT_APPROVED');
  if(!docs&&stable(files)!==stable(c.files))fail('MVP_UNRELATED_HEAD_SOURCE_CHANGED');
  return hash;
 };
 const assertVersion=async n=>{
  if(!version(n)||sourceFingerprint(await api.readVersionFiles(sid,n))!==fingerprint)
   fail('MVP_VERSION_READBACK_MISMATCH');
  return n;
 };
 const findVersion=async()=>{
  const list=await api.versions(sid);
  if(!Array.isArray(list)||list.some(v=>!version(v?.versionNumber))||
    new Set(list.map(v=>v.versionNumber)).size!==list.length)fail('MVP_VERSION_INVENTORY_INVALID');
  const matches=list.filter(v=>v.description===description);
  if(matches.length>1)fail('MVP_VERSION_AMBIGUOUS');
  if(!matches.length)return null;
  return assertVersion(matches[0].versionNumber);
 };
 let n=fixed?await assertVersion(a.resumeVersion):await findVersion();
 // Immutable content and exact protected version number, not description,
 // are the authority in RESUME/ACTIVATE_EXISTING. A later unrelated version
 // or changed HEAD is not treated as an expected metadata delay.
 let endpoint=null;
 const readDep=async()=>{
  const d=await api.readDeployment(sid,did);
  if(d?.id!==did||d.executeAs!=='USER_DEPLOYING'||d.access!=='ANYONE_ANONYMOUS'||
     typeof d.endpoint!=='string'||!d.endpoint||!version(d.versionNumber)||
     (d.versionNumber!==a.previousVersion&&d.versionNumber!==n)||
     (endpoint!==null&&endpoint!==d.endpoint))fail('MVP_DEPLOYMENT_CHANGED');
  endpoint=d.endpoint;return d;
 };
 let headHash=await readHead(),d=await readDep();
 if(fixed&&headHash!==fingerprint)fail('MVP_RESUME_BASELINE_MISMATCH');
 if(mode==='RESUME'&&d.versionNumber!==n)
  d=await poll(readDep,v=>v.versionNumber===n,'MVP_RESUME_ACTIVE_VERSION_TIMEOUT');
 if(d.versionNumber===n&&headHash!==fingerprint)fail('MVP_DEPLOYED_HEAD_CONFLICT');
 await api.checkpoint({stage:'MVP_PREVIOUS_VERSION_VERIFIED',sourceSha:c.sourceSha,installerSha:pin.installerSha,
  installMode:mode,previousVersion:a.previousVersion,candidateHash:fingerprint});
 // A pre-existing candidate HEAD with no matching version is ambiguous after
 // a lost create-version acknowledgement. Require explicit proof of absence
 // in the protected approval before creating from that state. It is not a
 // general retry flag or permission to create a different version.
 const startedAtCandidate=headHash===fingerprint;
 if(headHash!==fingerprint){
  if(fixed||await readHead()!==a.previousHeadHash||(await readDep()).versionNumber!==a.previousVersion)
   fail('MVP_HEAD_CHANGED');
  if(await readHead()!==a.previousHeadHash)fail('MVP_HEAD_CHANGED');
  let ack=true;try{await api.pushExistingSource(sid,c.files);}catch{ack=false;}
  await poll(readHead,h=>h===fingerprint,ack?'MVP_SOURCE_READBACK_TIMEOUT':'MVP_SOURCE_WRITE_UNKNOWN');
 }
 await api.checkpoint({stage:'MVP_SOURCE_VERIFIED',sourceSha:c.sourceSha});
 if(n===null){
  if(fixed)fail('MVP_RESUME_BASELINE_MISMATCH');
  if((await readDep()).versionNumber!==a.previousVersion||await readHead()!==fingerprint)fail('MVP_HEAD_CHANGED');
  // Re-observe inventory before any version mutation; do not rely on a
  // local checkpoint or repeat a create with an unknown outcome.
  n=await findVersion();
  if(n===null&&startedAtCandidate){
   const evidence=a.versionAbsence;
   if(!evidence||!id(evidence.evidenceRef)||!version(evidence.latestVersion)||
      Object.keys(evidence).sort().join(',')!=='evidenceRef,latestVersion')fail('MVP_VERSION_ABSENCE_UNCERTAIN');
   const list=await api.versions(sid);
   if(!Array.isArray(list)||!list.length||list.some(v=>!version(v?.versionNumber))||
      Math.max(...list.map(v=>v.versionNumber))!==evidence.latestVersion||
      list.some(v=>v.description===description))fail('MVP_VERSION_ABSENCE_CHANGED');
  }
  if(n===null){
   if(await readHead()!==fingerprint||(await readDep()).versionNumber!==a.previousVersion)fail('MVP_HEAD_CHANGED');
   const existing=await findVersion();
   if(existing!==null)n=existing;
   else{
    let created=null,ack=true;
    try{created=await api.createVersion(sid,description);}catch{ack=false;}
    if(ack&&!version(created))ack=false;
    n=await poll(findVersion,v=>v!==null,ack?'MVP_VERSION_READBACK_TIMEOUT':'MVP_VERSION_WRITE_UNKNOWN');
    if(ack&&created!==n)fail('MVP_VERSION_IDENTITY_MISMATCH');
   }
  }
 }
 await assertVersion(n);
 await api.checkpoint({stage:'MVP_VERSION_VERIFIED',version:n});
 if(await readHead()!==fingerprint)fail('MVP_HEAD_CHANGED');
 d=await readDep();
 if(d.versionNumber!==n){
  if(mode==='RESUME'||d.versionNumber!==a.previousVersion)fail('MVP_RESUME_BASELINE_MISMATCH');
  await verifyTarget();
  if(await readHead()!==fingerprint||(await readDep()).versionNumber!==a.previousVersion)fail('MVP_DEPLOYMENT_CHANGED');
  await assertVersion(n);
  let ack=true;
  try{await api.updateExistingDeployment(sid,did,n,description);}
  catch(e){if(e?.message==='MVP_DEPLOYMENT_RECEIPT_CONFLICT')throw e;ack=false;}
  d=await poll(readDep,v=>v.versionNumber===n,ack?'MVP_ACTIVE_VERSION_READBACK_TIMEOUT':'MVP_DEPLOYMENT_WRITE_UNKNOWN');
 }
 async function qualify(){
  await verifyTarget();
  const active=await readDep();
  if(active.versionNumber!==n)fail('MVP_ACTIVE_VERSION_CHANGED');
  await assertVersion(n);
  if(await readHead()!==fingerprint)fail('MVP_HEAD_CHANGED');
  await poll(()=>api.health(sid,did),h=>{
   if(h?.ok!==true||h.status!==200)fail('MVP_SOURCE_HEALTH_UNKNOWN');
   if(h.result?.gas7SourceSha===c.sourceSha&&h.result?.gas7Mode==='MVP_MANUAL_CANDIDATE')return true;
   // Only the independently read previous runtime marker may be stale.
   if(h.result?.gas7SourceSha===previousConfig.sourceSha&&previousConfig.sourceSha!==c.sourceSha)return false;
   fail('MVP_RUNTIME_SHA_MISMATCH');
  },'MVP_RUNTIME_HEALTH_TIMEOUT');
  const last=await readDep();
  if(last.versionNumber!==n)fail('MVP_ACTIVE_VERSION_CHANGED');
  if(await readHead()!==fingerprint)fail('MVP_HEAD_CHANGED');
  return last;
 }
 const installed={sourceSha:c.sourceSha,installerSha:pin.installerSha,installMode:mode,version:n,deploymentId:did,endpoint:d.endpoint,
   candidateHash:fingerprint,previousVersion:a.previousVersion,operational:false};
 await api.checkpoint({...installed,stage:'MVP_SOURCE_DEPLOYED_UNVERIFIED_RUNTIME',
   configuration:{state:configure?'PENDING':'UNCONFIGURED'}});
 await qualify();
 if(!configure){
  const result={...installed,stage:'MVP_SOURCE_INSTALLED_UNCONFIGURED',configuration:{state:'UNCONFIGURED'}};
  await api.checkpoint(result);return result;
 }
 const setup=await api.initialize(sid,did,n,qualify);
 if(setup?.state!=='CONFIGURED'||setup.sourceSha!==c.sourceSha||setup.profilePresent!==true||
    setup.noncePresent!==true||!['UNINITIALIZED','ACTIVE'].includes(setup.registryState))
  fail('MVP_PROVISION_READBACK_REQUIRED');
 if(a.initializeOwner===true&&(setup.registryState!=='ACTIVE'||!['CREATED','ALREADY_ACTIVE'].includes(setup.genesis)))
  fail('MVP_GENESIS_READBACK_REQUIRED');
 await qualify();
 const result={...installed,stage:'MVP_CONFIGURED_UNVERIFIED_RUNTIME',
   configuration:{state:'CONFIGURED',...(setup.commissioningMode===undefined?{}:{commissioningMode:setup.commissioningMode}),registryState:setup.registryState,profilePresent:true,noncePresent:true,
    bootstrapPresent:setup.bootstrapPresent===true,...(a.initializeOwner===true?{genesis:setup.genesis}:{}),providerReadPresent:setup.providerReadPresent===true,providerWritePresent:setup.providerWritePresent===true}};
 await api.checkpoint(result);return result;
}
