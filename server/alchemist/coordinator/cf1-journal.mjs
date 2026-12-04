export function createCf1Journal(contract){
  const copy=x=>JSON.parse(JSON.stringify(x));
  const fail=c=>{throw Error(c)};
  const integer=x=>Number.isSafeInteger(x)&&x>=0;
  const empty=()=>({anchor:{sequence:0,hash:"0".repeat(64),proofRef:null},records:[]});
  function verify(j){
    if(!j||!integer(j.anchor?.sequence)||!Array.isArray(j.records)||j.records.length>256||!(/^[a-f0-9]{64}$/.test(j.anchor.hash)))fail("JOURNAL_INVALID");
    if(j.anchor.sequence===0?(j.anchor.hash!=="0".repeat(64)||j.anchor.proofRef!==null):typeof j.anchor.proofRef!=="string")fail("JOURNAL_ANCHOR");
    let sequence=j.anchor.sequence,hash=j.anchor.hash;
    for(const r of j.records){const {hash:h,...v}=r;if(v.sequence!==++sequence||v.previousHash!==hash||contract.digest(v)!==h)fail("JOURNAL_CHAIN");hash=h}
    return {sequence,hash};
  }
  function append(j,summary){
    const head=verify(j);if(j.records.length>=256)fail("JOURNAL_FULL");
    const v={sequence:head.sequence+1,previousHash:head.hash,summary};if(!integer(v.sequence))fail("JOURNAL_RANGE");
    return {...j,records:[...j.records,{...v,hash:contract.digest(v)}]};
  }
  function batch(j,count){
    verify(j);if(!integer(count)||count<1||count>j.records.length)fail("ARCHIVE_COUNT");
    const records=copy(j.records.slice(0,count)),last=records.at(-1);
    const v={fromAnchor:copy(j.anchor),records,toAnchor:{sequence:last.sequence,hash:last.hash}};
    return {...v,batchDigest:contract.digest(v)};
  }
  function compact(j,count,port){
    const b=batch(j,count),p=port?.verifyArchivedBatch?.(b);
    if(!p||p.batchDigest!==b.batchDigest||p.sequence!==b.toAnchor.sequence||p.hash!==b.toAnchor.hash||typeof p.proofRef!=="string"||!p.proofRef)fail("ARCHIVE_READBACK_REQUIRED");
    // The port must independently verify immutable storage and current checkpoint.
    // No implicit genesis, no deletion of replay identities.
    const next={anchor:{...b.toAnchor,proofRef:p.proofRef},records:copy(j.records.slice(count))};verify(next);return next;
  }
  function verifyBatches(start,batches,expectedHead){
    if(!start||!Array.isArray(batches)||batches.length>256||!expectedHead)fail("ARCHIVE_CHAIN_INPUT");
    let head={sequence:start.sequence,hash:start.hash};
    for(const b of batches){
      const {batchDigest,...v}=b;
      if(contract.digest(v)!==batchDigest||b.fromAnchor.sequence!==head.sequence||b.fromAnchor.hash!==head.hash)fail("ARCHIVE_CHAIN");
      head=verify({anchor:b.fromAnchor,records:b.records});
      if(head.sequence!==b.toAnchor.sequence||head.hash!==b.toAnchor.hash)fail("ARCHIVE_CHAIN");
    }
    if(head.sequence!==expectedHead.sequence||head.hash!==expectedHead.hash)fail("ARCHIVE_HEAD_MISMATCH");
    return head;
  }
  return {empty,verify,append,batch,compact,verifyBatches};
}
