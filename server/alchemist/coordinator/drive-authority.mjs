// GAS7-MVP-FINAL: one fixed native Google Docs/Drive authority object.
// Uses provider revision CAS + existing GAS script lock + protected current head.
// The IAM payload codec and admission are the actual IAM-47 implementation,
// not a new identity provider. No SQL, no new signer or external service.
export function createGas7AuthorityStore({Drive,UrlFetchApp,ScriptApp,storePort,profile,normalizeAuthority,admitBootstrap,admitMutation,afterMutation=null}){
  const fail=code=>{throw Error(code);};
  const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(x);
  const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
  const seq=x=>Number.isSafeInteger(x)&&x>=1;
  const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.prototype.hasOwnProperty.call(v,x));
  const p=Object.freeze({...profile}),floorKey='gas7.iam.authority.floor.v1';
  const empty='{"version":1,"state":"UNINITIALIZED"}',zero='0'.repeat(64);
  if(![p.documentId,p.parentId,p.ownerPermissionId,p.scope,p.epoch].every(id)||
     !(p.readerPermissionId===null||id(p.readerPermissionId))||p.readerPermissionId===p.ownerPermissionId||
     [normalizeAuthority,admitBootstrap,admitMutation,storePort?.withLock,storePort?.get,storePort?.set,storePort?.sha256].some(x=>typeof x!=='function')||
     (afterMutation!==null&&typeof afterMutation!=='function')||
     typeof Drive?.Files?.get!=='function'||typeof Drive?.Permissions?.list!=='function'||
     typeof UrlFetchApp?.fetch!=='function'||typeof ScriptApp?.getOAuthToken!=='function')fail('AUTHORITY_CONFIG');
  const hash=s=>{const h=storePort.sha256(s);if(!digest(h))fail('AUTHORITY_DIGEST');return h;};
  function verifyScope(){
    const d=Drive.Files.get(p.documentId,{fields:'id,mimeType,parents,trashed,driveId,ownedByMe,owners(permissionId),capabilities(canEdit)'});
    if(d?.id!==p.documentId||d.mimeType!=='application/vnd.google-apps.document'||d.trashed!==false||d.driveId||
       d.ownedByMe!==true||d.capabilities?.canEdit!==true||d.parents?.length!==1||d.parents[0]!==p.parentId||
       d.owners?.length!==1||d.owners[0].permissionId!==p.ownerPermissionId)fail('AUTHORITY_DRIVE_SCOPE');
    const expected=new Map([[p.ownerPermissionId,'owner']]);
    if(p.readerPermissionId!==null)expected.set(p.readerPermissionId,'reader');
    const seen=new Set(),pages=new Set();let token,n=0;
    do{
      if(++n>4||(token&&pages.has(token)))fail('AUTHORITY_ACL_INCOMPLETE');
      if(token)pages.add(token);
      const opts={fields:'nextPageToken,permissions(id,type,role,deleted,pendingOwner,view)',pageSize:100};
      if(token)opts.pageToken=token;
      const r=Drive.Permissions.list(p.documentId,opts);
      if(!Array.isArray(r?.permissions))fail('AUTHORITY_ACL_INCOMPLETE');
      for(const q of r.permissions){
        if(!expected.has(q.id)||seen.has(q.id)||q.type!=='user'||q.role!==expected.get(q.id)||
           q.deleted===true||q.pendingOwner===true||q.view)fail('AUTHORITY_ACL_DENIED');
        seen.add(q.id);
      }
      token=r.nextPageToken;
    }while(token);
    if(seen.size!==expected.size)fail('AUTHORITY_ACL_INCOMPLETE');
  }
  const endpoint='https://docs.googleapis.com/v1/documents/'+p.documentId;
  function call(method,suffix,body){
    const token=ScriptApp.getOAuthToken();if(typeof token!=='string'||!token)fail('AUTHORITY_OAUTH');
    const opts={method,headers:{Authorization:'Bearer '+token,Accept:'application/json','Cache-Control':'no-cache'},
      followRedirects:false,validateHttpsCertificates:true,muteHttpExceptions:true};
    if(body!==undefined){opts.contentType='application/json';opts.payload=JSON.stringify(body);}
    let r;try{r=UrlFetchApp.fetch(endpoint+suffix,opts);}catch{fail('AUTHORITY_TRANSPORT_UNKNOWN');}
    const status=r.getResponseCode();if(status!==200)fail('AUTHORITY_HTTP_'+String(status));
    const s=r.getContentText();if(typeof s!=='string'||s.length>1048576)fail('AUTHORITY_RESPONSE_LIMIT');
    try{return JSON.parse(s);}catch{fail('AUTHORITY_RESPONSE_INVALID');}
  }
  function decode(raw){
    let v;try{v=JSON.parse(raw);}catch{fail('AUTHORITY_JSON');}
    const k=['version','state','scope','epoch','sequence','previous','operationId','authority'];
    if(!exact(v,k)||v.version!==1||v.state!=='ACTIVE'||v.scope!==p.scope||v.epoch!==p.epoch||
       !seq(v.sequence)||!digest(v.previous)||!id(v.operationId))fail('AUTHORITY_RECORD');
    // Actual IAM codec must validate all verified principals, grants, device
    // bindings, generations, denies and any required cryptographic proof.
    const authority=normalizeAuthority(v.authority);
    if(!authority||typeof authority!=='object'||Array.isArray(authority))fail('AUTHORITY_PAYLOAD');
    const record={version:1,state:'ACTIVE',scope:p.scope,epoch:p.epoch,sequence:v.sequence,
      previous:v.previous,operationId:v.operationId,authority};
    const canonical=JSON.stringify(record);
    if(raw!==canonical||canonical.length>131072)fail('AUTHORITY_CANONICAL');
    return {record,digest:hash(canonical),canonical};
  }
  function rawRead(){
    verifyScope();const v=call('get','');
    if(v?.documentId!==p.documentId||typeof v.revisionId!=='string'||!v.revisionId||
       !Array.isArray(v.body?.content)||v.tabs?.length)fail('AUTHORITY_DOC_READ');
    const content=v.body.content.filter((e,i)=>!(i===0&&e.sectionBreak));
    const parts=content[0]?.paragraph?.elements;
    if(content.length!==1||!Array.isArray(parts)||!parts.length||
       parts.some(e=>typeof e.textRun?.content!=='string'))fail('AUTHORITY_DOC_LAYOUT');
    const raw=parts.map(e=>e.textRun.content).join('');
    if(!raw.endsWith('\n')||raw.slice(0,-1).includes('\n')||raw.length>131073||
       content[0].startIndex!==1||content[0].endIndex!==1+raw.length)fail('AUTHORITY_DOC_LAYOUT');
    return {revision:v.revisionId,raw:raw.slice(0,-1)};
  }
  function floorFor(v){return JSON.stringify({scope:p.scope,epoch:p.epoch,sequence:v.record.sequence,digest:v.digest,operationId:v.record.operationId});}
  function current(){
    const d=rawRead(),v=decode(d.raw);
    if(storePort.get(floorKey)!==floorFor(v))fail('AUTHORITY_HEAD_MISMATCH');
    return {...v,revision:d.revision};
  }
  function commit(old,next){
    // Native requiredRevisionId CAS; no retry on uncertainty.
    const result=call('post',':batchUpdate',{writeControl:{requiredRevisionId:old.revision},requests:[
      {deleteContentRange:{range:{startIndex:1,endIndex:old.raw.length+1}}},
      {insertText:{location:{index:1},text:next.canonical}}]});
    if(result?.documentId!==p.documentId)fail('AUTHORITY_WRITE_UNKNOWN');
    const after=rawRead();if(after.raw!==next.canonical)fail('AUTHORITY_READBACK_UNKNOWN');
    const floor=floorFor(next);storePort.set(floorKey,floor);
    if(storePort.get(floorKey)!==floor)fail('AUTHORITY_HEAD_UNKNOWN');
    return {sequence:next.record.sequence,digest:next.digest,operationId:next.record.operationId};
  }
  return {
    // Internal only. Run protected effects within this lock with the current
    // record; do not reacquire the same script lock inside the callback.
    withCurrent(fn){if(typeof fn!=='function')fail('AUTHORITY_INTERNAL');return storePort.withLock(()=>fn(current()));},
    read(){return storePort.withLock(current);},
    // Internal commissioning inspection: same fixed object/ACL and floor,
    // no mutation or automatic genesis. Caller may already hold the lock.
    inspectProvisioning(){return storePort.withLock(()=>{
      const d=rawRead();
      if(d.raw===empty){
       if(storePort.get(floorKey)!==null)fail('AUTHORITY_HEAD_MISMATCH');
       return {state:'UNINITIALIZED'};
      }
      const v=decode(d.raw);
      if(storePort.get(floorKey)!==floorFor(v))fail('AUTHORITY_HEAD_MISMATCH');
      return {state:'ACTIVE',record:v.record};
    });},
    initialize(record,proof){
      return storePort.withLock(()=>{
        const old=rawRead();
        if(old.raw!==empty||storePort.get(floorKey)!==null)fail('AUTHORITY_ALREADY_INITIALIZED');
        const next=decode(JSON.stringify(record));
        if(next.record.sequence!==1||next.record.previous!==zero||admitBootstrap(next.record,proof)!==true)fail('AUTHORITY_BOOTSTRAP_DENIED');
        return commit(old,next);
      });
    },
    replace(expectedDigest,record,proof){
      return storePort.withLock(()=>{
        const old=current(),next=decode(JSON.stringify(record));
        if(expectedDigest!==old.digest||next.record.previous!==old.digest||
           next.record.sequence!==old.record.sequence+1||next.record.operationId===old.record.operationId)fail('AUTHORITY_CONFLICT');
        if(admitMutation(old.record,next.record,proof)!==true)fail('AUTHORITY_MUTATION_DENIED');
        const receipt=commit({revision:old.revision,raw:old.canonical},next);
        // Trusted internal completion, after exact Docs and protected floor
        // readback, still inside the existing lock. Never a request callback.
        if(afterMutation!==null)afterMutation(old,next,proof,receipt);
        return receipt;
      });
    }
  };
}
