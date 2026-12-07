// GAS7-INFRA-03 r1. Internal helper, not a route or an authorization issuer.
// Integrate only into the admitted GAS7 composition with the real current OWNER verifier.
// profile is trusted deployment configuration, never request JSON. No account data, raw
// provider errors, folder contents, permission IDs or credentials are returned.
export function readGas7StorageEvidence({Drive, profile, authorizeOwner, clock = () => Date.now()}) {
  const denied = () => ({ok:false, code:'OWNER_REQUIRED'});
  const authorized = () => { try { return authorizeOwner() === true; } catch { return false; } };
  if (!authorized()) return denied();
  const ident = x => typeof x === 'string' && /^[A-Za-z0-9_-]{10,128}$/.test(x);
  const email = x => typeof x === 'string' && x.length <= 254 ? x.trim().toLowerCase() : '';
  const p = profile || {};
  const refs = [p.rootRef, p.journalRef, p.archiveRef, p.registryRef];
  if (!refs.every(ident) || new Set(refs).size !== 4 || !email(p.expectedOwnerEmail).includes('@'))
    return {ok:false, code:'PRIVATE_PROFILE_REQUIRED'};
  const result = {ok:true, version:1, observedAt:clock(), identity:'NOT_ATTESTED', folders:{},
    independentCustody:'NOT_QUALIFIED', archiveWriteReadback:'NOT_RUN',
    durableIntentAndAck:'NOT_QUALIFIED', registryAuthority:'NOT_QUALIFIED'};
  let u;
  try { u = Drive.About.get({fields:'user(permissionId,emailAddress)'}).user; }
  catch { return authorized() ? {...result,ok:false,code:'RUNTIME_IDENTITY_UNAVAILABLE'} : denied(); }
  if (!ident(u?.permissionId) || !email(u?.emailAddress) || email(u.emailAddress)!==email(p.expectedOwnerEmail))
    return authorized() ? {...result,ok:false,code:'RUNTIME_IDENTITY_MISMATCH'} : denied();
  result.identity='EXPECTED_OWNER_MATCH';
  function inspect(id, parent) {
    let stage='METADATA';
    try {
      const v=Drive.Files.get(id,{fields:'id,mimeType,parents,trashed,ownedByMe,owners(permissionId),driveId,capabilities(canAddChildren,canListChildren,canEdit)'});
      if(v?.id!==id || v.mimeType!=='application/vnd.google-apps.folder' || v.trashed!==false || v.driveId || v.ownedByMe!==true ||
          !Array.isArray(v.parents) || v.parents.length!==1 || v.parents[0]!==parent ||
          !Array.isArray(v.owners) || v.owners.length!==1 || v.owners[0].permissionId!==u.permissionId)
        return {status:'BLOCKED',code:'FOLDER_SCOPE_OR_OWNER_MISMATCH'};
      stage='ACL';
      let count=0, next, pages=0; const seen=new Set();
      do {
        if (++pages>4 || (next && seen.has(next))) return {status:'BLOCKED',code:'ACL_INCOMPLETE'};
        if(next) seen.add(next);
        const options={fields:'nextPageToken,permissions(id,type,role,deleted,pendingOwner,view)',pageSize:100};
        if(next) options.pageToken=next;
        const page=Drive.Permissions.list(id,options);
        if(!Array.isArray(page?.permissions)) return {status:'BLOCKED',code:'ACL_INCOMPLETE'};
        for(const perm of page.permissions){
          count++;
          if(count!==1 || perm.id!==u.permissionId || perm.type!=='user' || perm.role!=='owner' || perm.deleted===true || perm.pendingOwner===true || perm.view)
            return {status:'BLOCKED',code:'ACL_NOT_OWNER_ONLY'};
        }
        next=page.nextPageToken;
        if(next!==undefined && next!==null && (typeof next!=='string'||!next)) return {status:'BLOCKED',code:'ACL_INCOMPLETE'};
      } while(next);
      if(count!==1) return {status:'BLOCKED',code:'ACL_INCOMPLETE'};
      if(v.capabilities?.canListChildren!==true) return {status:'BLOCKED',code:'RUNTIME_LIST_NOT_ADMITTED'};
      stage='LIST';
      const page=Drive.Files.list({q:"'"+id+"' in parents and trashed = false",fields:'files(id),nextPageToken,incompleteSearch',pageSize:1});
      if(!Array.isArray(page?.files) || page.incompleteSearch===true) return {status:'BLOCKED',code:'RUNTIME_LIST_INCOMPLETE'};
      return {status:'READ_METADATA_PASS',ownerOnly:true,expectedParent:true,listRead:true,
        canAddChildren:v.capabilities.canAddChildren===true,canEdit:v.capabilities.canEdit===true,
        writeReadback:'NOT_RUN'};
    } catch { return {status:'BLOCKED',code:'RUNTIME_'+stage+'_READ_FAILED'}; }
  }
  result.folders.journal=inspect(p.journalRef,p.rootRef);
  result.folders.archive=inspect(p.archiveRef,p.journalRef);
  result.folders.registry=inspect(p.registryRef,p.rootRef);
  // Recheck before disclosure; metadata never confers new authority.
  if(!authorized()) return denied();
  result.observedAt=clock();
  result.ok=Object.values(result.folders).every(x=>x.status==='READ_METADATA_PASS');
  return result;
}
