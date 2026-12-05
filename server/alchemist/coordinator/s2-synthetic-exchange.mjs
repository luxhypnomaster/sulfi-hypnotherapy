export function createS2SyntheticExchange({contract:c,adapter,profile:rawProfile,ports}){
  // Synthetic only: this is a durable protocol model, not an HTTP endpoint,
  // machine identity verifier, or operational receiver.
  const fail=x=>{throw Error(x)},check=(x,k)=>{if(!x)fail(k)},copy=x=>JSON.parse(JSON.stringify(x));
  const p=adapter.profile(rawProfile),profileDigest=c.digest(p);
  const id=x=>typeof x==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x);
  const nat=x=>Number.isSafeInteger(x)&&x>=0;
  const hex=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
  function exact(x,keys){return x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k))}
  function empty(){return {version:1,profileDigest,testId:p.testId,revision:0,lastAt:0,exchange:null}}
  function validReceipt(r,kind){
    return exact(r,["kind","testId","requestId","nonce","messageId","messageDigest","recordedAt","revision","providerMutation"])&&r.kind===kind&&r.testId===p.testId&&id(r.requestId)&&id(r.nonce)&&id(r.messageId)&&hex(r.messageDigest)&&nat(r.recordedAt)&&nat(r.revision)&&r.revision>0&&r.providerMutation===false;
  }
  function validate(s){
    check(exact(s,["version","profileDigest","testId","revision","lastAt","exchange"])&&s.version===1&&s.profileDigest===profileDigest&&s.testId===p.testId&&nat(s.revision)&&nat(s.lastAt),"S2_EXCHANGE_STATE");
    const x=s.exchange;
    if(x===null){check(s.revision===0,"S2_EXCHANGE_GENESIS");return s}
    check(exact(x,["requestId","nonce","hello","ack","final"])&&id(x.requestId)&&id(x.nonce)&&exact(x.hello,["messageId","messageDigest"])&&id(x.hello.messageId)&&hex(x.hello.messageDigest)&&validReceipt(x.ack,"TEST_ACK")&&x.ack.requestId===x.requestId&&x.ack.nonce===x.nonce&&x.ack.messageId===x.hello.messageId&&x.ack.messageDigest===x.hello.messageDigest&&x.ack.revision===1&&x.ack.recordedAt<=s.lastAt,"S2_EXCHANGE_BINDING");
    if(x.final===null)check(s.revision===1,"S2_EXCHANGE_REVISION");
    else check(s.revision===2&&validReceipt(x.final,"TEST_FINAL")&&x.final.revision===2&&x.final.requestId===x.requestId&&x.final.nonce===x.nonce&&x.final.messageId!==x.hello.messageId&&x.final.recordedAt>=x.ack.recordedAt&&x.final.recordedAt<=s.lastAt,"S2_EXCHANGE_FINAL");
    return s;
  }
  function verify(m,now){
    check(exact(m,["version","type","profileDigest","testId","requestId","nonce","messageId","payload"])&&m.version===1&&m.profileDigest===profileDigest&&m.testId===p.testId&&[m.requestId,m.nonce,m.messageId].every(id)&&nat(now)&&now<p.expiresAt,"S2_TEST_MESSAGE");
    if(m.type==="TEST_HELLO")check(exact(m.payload,["kind"])&&m.payload.kind==="TEST_HELLO","S2_TEST_PAYLOAD");
    else if(m.type==="TEST_FINAL")check(exact(m.payload,["kind","ackDigest"])&&m.payload.kind==="TEST_FINAL"&&hex(m.payload.ackDigest),"S2_TEST_PAYLOAD");
    else fail("S2_TEST_TYPE");
    const digest=c.digest(m),v=ports?.evidence?.verifyMessage?.(copy(m),copy(p),now);
    check(v&&v.messageDigest===digest&&v.profileDigest===profileDigest&&v.purpose==="SYNTHETIC_ROUNDTRIP"&&v.messageType===m.type&&id(v.proofRef)&&nat(v.expiresAt)&&v.expiresAt>now,"S2_TEST_VERIFIED_PROOF_REQUIRED");
    return digest;
  }
  function apply(store,m,now){
    const digest=verify(m,now),s=validate(store.read()),x=s.exchange;
    check(now>=s.lastAt,"S2_TEST_CLOCK");
    if(x){
      check(x.requestId===m.requestId&&x.nonce===m.nonce,"S2_TEST_REQUEST_CONFLICT");
      if(m.messageId===x.hello.messageId){check(m.type==="TEST_HELLO"&&digest===x.hello.messageDigest,"S2_TEST_MESSAGE_CONFLICT");return {kind:"DURABLE_RECEIPT",duplicate:true,receipt:copy(x.ack)}}
      if(x.final&&m.messageId===x.final.messageId){check(m.type==="TEST_FINAL"&&digest===x.final.messageDigest,"S2_TEST_MESSAGE_CONFLICT");return {kind:"DURABLE_RECEIPT",duplicate:true,receipt:copy(x.final)}}
    }
    const next=copy(s);next.revision++;next.lastAt=now;
    let receipt;
    if(m.type==="TEST_HELLO"){
      check(!x,"S2_TEST_ALREADY_RESERVED");
      receipt={kind:"TEST_ACK",testId:p.testId,requestId:m.requestId,nonce:m.nonce,messageId:m.messageId,messageDigest:digest,recordedAt:now,revision:next.revision,providerMutation:false};
      next.exchange={requestId:m.requestId,nonce:m.nonce,hello:{messageId:m.messageId,messageDigest:digest},ack:receipt,final:null};
    }else{
      check(x&&!x.final&&m.payload.ackDigest===c.digest(x.ack),"S2_TEST_ACK_REQUIRED");
      const closed=ports?.evidence?.verifySyntheticClosure?.(copy(m),copy(x.ack),copy(p),now);
      check(closed&&closed.messageDigest===digest&&closed.ackDigest===m.payload.ackDigest&&closed.noFurtherEffect===true&&closed.noEffectOccurred===true&&closed.receiverFenceClosed===true&&id(closed.proofRef),"S2_TEST_CLOSURE_REQUIRED");
      receipt={kind:"TEST_FINAL",testId:p.testId,requestId:m.requestId,nonce:m.nonce,messageId:m.messageId,messageDigest:digest,recordedAt:now,revision:next.revision,providerMutation:false};
      next.exchange.final=receipt;
    }
    validate(next);
    check(store.compareAndSwap(s.revision,next)===true,"S2_TEST_COMMIT_UNKNOWN");
    // No acknowledgement before durable CAS and exact readback.
    check(c.digest(validate(store.read()))===c.digest(next),"S2_TEST_READBACK_UNKNOWN");
    return {kind:"DURABLE_RECEIPT",duplicate:false,receipt:copy(receipt)};
  }
  function lookup(store,q,now){
    check(exact(q,["testId","requestId","nonce"])&&q.testId===p.testId&&id(q.requestId)&&id(q.nonce)&&nat(now),"S2_TEST_LOOKUP");
    const v=ports?.evidence?.verifyLookup?.(copy(q),copy(p),now);
    check(v&&v.queryDigest===c.digest(q)&&v.profileDigest===profileDigest&&v.purpose==="SYNTHETIC_READ"&&id(v.proofRef)&&nat(v.expiresAt)&&v.expiresAt>now,"S2_TEST_LOOKUP_PROOF_REQUIRED");
    const s=validate(store.read()),x=s.exchange;
    if(!x||x.requestId!==q.requestId||x.nonce!==q.nonce)return {kind:"NOT_FOUND_UNPROVEN",redispatch:false};
    return {kind:"FOUND",ack:copy(x.ack),final:copy(x.final),redispatch:false};
  }
  return {empty,validate,apply,lookup};
}
