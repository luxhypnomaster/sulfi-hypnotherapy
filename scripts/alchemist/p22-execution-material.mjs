// CI-only P22 final preparation; no provider or GAS7 mutations.
function executionMaterial(){
 const runtime=Object.freeze({sourceSha:'f4909c102dc0da4371ba22be852a3971a168bae3',version:13,fingerprint:'0120787ea89d16e183240bf14645294ca5d2f938640e53d1517b20c83873aed8',provisioningDigest:'4e3fe7d9dd618fdcc8961ae7705ebcc3f76e6286d757ee4989b81447d25a2cfe'});
 const p22=Object.freeze({sourceSha:'b961ffccb83b2a76b283a4fb942560730451f44e',appSha:'075aa35e3a3848eddc7159d9ed0b64fd9bc91a68',releaseRef:'refs/heads/deploy/task26-hobby-context',projectId:'01a21334-6ca1-7504-b994-a3b2a35445d4',environmentId:'01a21334-6ca0-760d-ad58-0ae8114257f7',serviceId:'01a21334-6ca1-752c-ad19-2ace271bde70',origin:'https://protocol22-staging-protokol22.onreza.app',previous:Object.freeze({deploymentId:'01a23ca8-0bdf-72b8-884b-2b626affd89c',releaseId:'a47f20cd-9a1b-4eb0-af3e-bc0780f2de86',generation:'98',commitSha:'e7715b77fb4003cf61632aeee0221d94288449b6'})});
 const fail=c=>{throw Error(c)},check=(v,c)=>{if(!v)fail(c)};
 const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
 const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(v);
 const sha=(v,n=64)=>typeof v==='string'&&new RegExp('^[a-f0-9]{'+n+'}$').test(v);
 const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
 const uuid7=v=>uuid(v)&&v[14]==='7'&&/[89ab]/.test(v[19]);
 const token=v=>typeof v==='string'&&/^nrz_[A-Za-z0-9]{32}$/.test(v);
 // "." is the documented repository-root value; "" and "./" are accepted
 // only as literal root aliases, never normalized for identity comparison.
 // No absolute path, parent, nested path, backslash or encoded traversal.
 const rootDirectory=v=>v===''||v==='.'||v==='./';
 function providerFromSealed(plan){
  const v=plan?.profile?.provider;
  check(v&&v.projectId===p22.projectId&&v.environmentId===p22.environmentId&&v.serviceId===p22.serviceId&&uuid(v.sourceId)&&v.branch===p22.releaseRef.slice(11)&&[v.branch,p22.releaseRef].includes(v.sourceRef)&&['https://github.com/luxhypnomaster/sulfi-hypnotherapy','https://github.com/luxhypnomaster/sulfi-hypnotherapy.git'].includes(v.gitUrl),'GATEWAY_SEALED_SOURCE_CONFLICT');
  check(rootDirectory(v.rootDirectory),'GATEWAY_SEALED_ROOT_NOT_REPOSITORY');
  return {projectId:v.projectId,environmentId:v.environmentId,serviceId:v.serviceId,sourceId:v.sourceId,gitUrl:v.gitUrl,rootDirectory:v.rootDirectory,sourceRef:v.sourceRef,origin:p22.origin};
 }
 function verifyProvider(actual,expected){
  check(rootDirectory(actual?.rootDirectory),'GATEWAY_PROVIDER_ROOT_NOT_REPOSITORY');
  check(expected&&rootDirectory(expected.rootDirectory)&&actual.serviceId===expected.serviceId&&actual.sourceId===expected.sourceId&&actual.sourceRef===expected.sourceRef&&actual.gitUrl===expected.gitUrl&&actual.rootDirectory===expected.rootDirectory&&actual.sourceType==='GIT'&&actual.deletionRequestedAt===null,'GATEWAY_SEALED_PROVIDER_CONFLICT');
  return true;
 }
 // Renewal is limited to the exact reviewed server commit and its separately
 // approved deployment. The legacy material assembler remains pinned to v13.
 function resolveApprovedRuntime(g,prior,materialMode=false){
  if(g?.sourceSha===runtime.sourceSha){check(g.version===runtime.version&&g.fingerprint===runtime.fingerprint,'GATEWAY_V13_PIN_CONFLICT');return runtime}
  const mode=prior?.mode??'INSTALL';
  check(!materialMode&&g?.sourceSha==='45f6772181c4cfd54fac24181f0092785303ac91'&&Number.isSafeInteger(g.version)&&g.version>runtime.version&&sha(g.fingerprint)&&id(g.scriptId)&&id(g.deploymentId)&&prior?.sourceSha===g.sourceSha&&prior.scriptId===g.scriptId&&prior.deploymentId===g.deploymentId&&prior.previousVersion===runtime.version&&prior.previousHeadHash===runtime.fingerprint&&prior.previousVersionHash===runtime.fingerprint&&prior.candidateHash===g.fingerprint&&prior.provisioningDigest===runtime.provisioningDigest&&(mode==='INSTALL'||(['RESUME','ACTIVATE_EXISTING'].includes(mode)&&prior.resumeVersion===g.version)),'GATEWAY_RENEWAL_RUNTIME_PIN_CONFLICT');
  return Object.freeze({sourceSha:g.sourceSha,version:g.version,fingerprint:g.fingerprint,provisioningDigest:runtime.provisioningDigest});
 }
 function verifyRuntime({version,sourceSha,fingerprint,headFingerprint,provisioningDigest},expected=runtime){
  check(version===expected.version&&sourceSha===expected.sourceSha&&fingerprint===expected.fingerprint&&headFingerprint===expected.fingerprint&&provisioningDigest===expected.provisioningDigest,expected===runtime?'GATEWAY_V13_PIN_CONFLICT':'GATEWAY_RENEWAL_RUNTIME_PIN_CONFLICT');return true;
 }
 function configCredential(reader,config){
  check(token(reader),'GATEWAY_READER_TOKEN_MISSING_OR_INVALID');
  check(token(config),'GATEWAY_CONFIG_TOKEN_MISSING_OR_INVALID');
  check(reader!==config,'GATEWAY_CONFIG_TOKEN_NOT_DISTINCT');return true;
 }
 function configGrants(meta,workspaceId){
  const rows=meta?.workspaces?.filter(x=>x.id===workspaceId);
  check(uuid(workspaceId)&&meta?.hasMore===false&&rows?.length===1&&Array.isArray(rows[0].permissions)&&['env.read','env.write','projects.read'].every(k=>rows[0].permissions.includes(k)),'GATEWAY_CONFIG_TOKEN_GRANTS_NOT_VERIFIED');return true;
 }
 // Construct an exact plan from already verified custody data. Evidence refs,
 // SQL isolation and provider safety are never synthesized here. The exact
 // digest is deterministic for the supplied operation IDs/material.
 function assemble({installerSha,sealedPlan,identity,registry,gas7,provider,databaseBinding,profile,intent,digest,now=Date.now()}){
  check(sha(installerSha,40)&&gas7?.sourceSha===runtime.sourceSha&&gas7.version===runtime.version&&gas7.fingerprint===runtime.fingerprint&&id(gas7.scriptId)&&id(gas7.deploymentId),'GATEWAY_V13_PIN_CONFLICT');
  const expected=providerFromSealed(sealedPlan),a=sealedPlan.profile.authority;
  check(digest(expected)===digest(provider),'GATEWAY_SEALED_PROVIDER_CONFLICT');
  check(registry?.record?.version===1&&registry.record.state==='ACTIVE'&&registry.record.sequence===1&&registry.record.previous==='0'.repeat(64)&&registry.record.scope===a.scope&&registry.record.epoch===a.epoch&&sha(registry.digest),'GATEWAY_REGISTRY_NOT_VIRGIN');
  const q=registry.record.authority,o=q?.accounts?.[0];
  check(q?.securityRevision==='0'&&q.accounts.length===1&&o.role==='OWNER'&&o.uid===sealedPlan.ownerUid&&o.subject===identity.sub&&o.subject===a.ownerSubject&&o.blocked===false&&q.installations?.length===0&&q.links?.length===0,'GATEWAY_REGISTRY_OWNER_CONFLICT');
  check(exact(databaseBinding,['databaseId','attachmentId','providerBranchId','connectionMode','uriDigest'])&&uuid(databaseBinding.databaseId)&&uuid(databaseBinding.attachmentId)&&id(databaseBinding.providerBranchId)&&databaseBinding.connectionMode==='direct'&&sha(databaseBinding.uriDigest),'GATEWAY_DATABASE_BINDING_INVALID');
  const profileKeys=['version','database','scope','epoch','audience','endpoint','targetRef','readerSubject','machineSubject','machineAudience','buildPolicy','ratePolicies','javaPath','classpath'];
  const s=sealedPlan.profile;
  check(exact(profile,profileKeys)&&profile.version===1&&/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(profile.endpoint||'')&&id(profile.database)&&profile.scope===a.scope&&profile.epoch===a.epoch&&profile.targetRef===s.targetRef&&profile.audience===s.r1Audience&&profile.machineSubject===s.effectMachineSubject&&profile.machineAudience===s.effectMachineAudience&&id(profile.readerSubject)&&![identity.sub,profile.machineSubject].includes(profile.readerSubject)&&typeof profile.javaPath==='string'&&profile.javaPath.startsWith('/')&&profile.javaPath.endsWith('/vendor/iam-attestation/jre/bin/java')&&profile.classpath===profile.javaPath.slice(0,-'jre/bin/java'.length)+'lib/*','GATEWAY_PROFILE_CONFLICT');
  const refs=['drainEvidenceRef','deliveryEvidenceRef','promotionEvidenceRef','cutoverEvidenceRef','installationAuthorizationRef'];
  check(exact(intent,['operationId','startupOperationId','validUntil',...refs])&&uuid7(intent.operationId)&&id(intent.startupOperationId)&&intent.startupOperationId!==intent.operationId&&Number.isSafeInteger(intent.validUntil)&&intent.validUntil>now&&refs.every(k=>id(intent[k])),'GATEWAY_INTENT_EVIDENCE_REQUIRED');
  const material={version:1,server:'P22',mode:'FIRST_INSTALL',operationId:intent.operationId,targetRef:s.targetRef,scope:a.scope,epoch:a.epoch,sourceSha:p22.sourceSha,runtimeSha:runtime.sourceSha,appSha:p22.appSha,authorityDigest:registry.digest,identityDigest:digest({uid:o.uid,subject:o.subject}),profileDigest:digest(profile),auto:true,previous:{...p22.previous},deliveryMode:'GREENFIELD_AUTO',releaseRef:p22.releaseRef,database:profile.database,startupOperationId:intent.startupOperationId,...Object.fromEntries(refs.map(k=>[k,intent[k]])),validUntil:intent.validUntil,backupDigest:null};
  return {version:1,installerSha,plan:{...material,planDigest:digest(material)},profile,provider,databaseBinding,gas7,resumeHolder:null};
 }
 // A final, already staged provider snapshot, measured in the existing
 // protected OWNER custody. The secret digest must come from actual scoped
 // value readback, not from a note, the expected URI, or masked metadata.
 function validateConfigurationQualification(draft,c,digest,now=Date.now()){
  const p=draft.plan,same=(a,b)=>digest(a)===digest(b);
  check(p?.server==='P22'&&p.mode==='FIRST_INSTALL'&&exact(c,['kind','evidenceRef','evidenceDigest','planDigest','provider','previous','snapshotDigest','verifiedDatabaseUriDigest','verifiedOwnerSubjectsDigest','observedAt','validUntil','semantics'])&&c.kind==='PROVIDER_QUALIFIED_CONFIG_STAGING_V2'&&c.planDigest===p.planDigest&&id(c.evidenceRef)&&sha(c.snapshotDigest)&&sha(c.evidenceDigest)&&c.evidenceDigest===digest(Object.fromEntries(Object.entries(c).filter(([k])=>k!=='evidenceDigest')))&&same(c.provider,draft.provider)&&same(c.previous,p.previous)&&sha(c.verifiedDatabaseUriDigest)&&c.verifiedDatabaseUriDigest===draft.databaseBinding?.uriDigest&&sha(c.verifiedOwnerSubjectsDigest)&&same(c.semantics,['EXCLUSIVE_CONFIG_WRITER','SCOPED_STAGED_CONFIG','NO_INDEPENDENT_AUTO','PROTECTED_VALUE_READBACK'])&&Number.isSafeInteger(c.observedAt)&&c.observedAt<=now&&Number.isSafeInteger(c.validUntil)&&c.validUntil>now&&c.validUntil<=p.validUntil,'GATEWAY_CONFIG_STAGING_EVIDENCE_REQUIRED');
  return c;
 }
 function finalize(draft,preflightQualification,configurationQualification,digest,now=Date.now()){
  const p=draft.plan,e=preflightQualification?.evidence,c=configurationQualification;
  const refs=['drainEvidenceRef','deliveryEvidenceRef','promotionEvidenceRef','cutoverEvidenceRef','installationAuthorizationRef'];
  const same=(x,y)=>digest(x)===digest(y);
  check(e&&preflightQualification.version===1&&preflightQualification.evidenceDigest===digest(e)&&e.kind==='OWNER_CUSTODY_P22_PREFLIGHT_V1'&&e.planDigest===p.planDigest&&same(e.provider,draft.provider)&&same(e.previous,p.previous)&&same(e.databaseBinding,draft.databaseBinding)&&refs.every(k=>e[k]===p[k])&&e.priorWriterFenced===true&&e.isolatedDatabaseAuthorized===true&&e.exclusiveServingWriter===true&&e.nativeAutoRetained===true&&Number.isSafeInteger(e.observedAt)&&e.observedAt<=now&&Number.isSafeInteger(e.validUntil)&&e.validUntil>now&&e.validUntil<=p.validUntil,'GATEWAY_PROTECTED_PREFLIGHT_EVIDENCE_REQUIRED');
  validateConfigurationQualification(draft,c,digest,now);
  return {...draft,preflightQualification,configurationQualification:c};
 }
 return {runtime,p22,rootDirectory,providerFromSealed,verifyProvider,verifyRuntime,resolveApprovedRuntime,configCredential,configGrants,assemble,validateConfigurationQualification,finalize};
}
export const {runtime,p22,rootDirectory,providerFromSealed,verifyProvider,verifyRuntime,resolveApprovedRuntime,configCredential,configGrants,assemble,validateConfigurationQualification,finalize}=executionMaterial();
