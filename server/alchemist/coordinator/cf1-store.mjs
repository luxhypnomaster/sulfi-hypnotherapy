export function createCf1SnapshotStore(port,{validate,prefix="gas7.cf1.v2.",maxChunks=64}={}){
  const fail=c=>{throw Error(c)},nat=x=>Number.isSafeInteger(x)&&x>=0;
  const hex=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
  if(typeof validate!=="function"||typeof prefix!=="string"||!/^[A-Za-z0-9_.-]{1,64}$/.test(prefix)||!nat(maxChunks)||maxChunks<4||maxChunks>128)fail("CF1_STORE_CONFIG");
  const headKey=prefix+"head",partKey=(slot,i)=>prefix+slot+"."+i;
  function sha(s){const h=port.sha256(s);if(!hex(h))fail("CF1_STORE_DIGEST");return h}
  function parse(raw){try{return JSON.parse(raw)}catch{fail("CF1_STORE_CORRUPT")}}
  function chunks(s){const out=[];for(let i=0;i<s.length;){let end=Math.min(i+2000,s.length);if(end<s.length&&s.charCodeAt(end-1)>=0xd800&&s.charCodeAt(end-1)<=0xdbff)end--;out.push(s.slice(i,end));i=end}return out}
  function readSlot(h){
    if(!h||Object.keys(h).length!==5||h.format!==2||!nat(h.revision)||h.slot!==(h.revision%2?"b":"a")||!nat(h.parts)||h.parts<1||h.parts>maxChunks||!hex(h.digest))fail("CF1_HEAD_INVALID");
    let raw="";for(let i=0;i<h.parts;i++){const p=port.get(partKey(h.slot,i));if(typeof p!=="string"||!p.length||p.length>2000)fail("CF1_PART_MISSING");raw+=p}
    if(sha(raw)!==h.digest)fail("CF1_STORE_CORRUPT");
    const s=validate(parse(raw));if(s.revision!==h.revision)fail("CF1_STORE_REVISION");return s;
  }
  function load(){const raw=port.get(headKey);if(raw===null)fail("CF1_STATE_MISSING");const h=parse(raw);return {head:h,state:readSlot(h)}}
  function save(next){
    validate(next);const raw=JSON.stringify(next),parts=chunks(raw);
    if(parts.length>maxChunks)fail("CF1_STORE_CAPACITY");
    const h={format:2,slot:next.revision%2?"b":"a",revision:next.revision,parts:parts.length,digest:sha(raw)};
    try{
      parts.forEach((v,i)=>port.set(partKey(h.slot,i),v));
      if(JSON.stringify(readSlot(h))!==raw)fail("CF1_STAGE_READBACK");
      port.set(headKey,JSON.stringify(h));
      const observed=load();if(JSON.stringify(observed.head)!==JSON.stringify(h)||JSON.stringify(observed.state)!==raw)fail("CF1_COMMIT_READBACK");
    }catch{fail("CF1_STORE_WRITE_UNCERTAIN")}
  }
  function checkCapacity(next){
    const raw=JSON.stringify(next),outstanding=next.queue.jobs.filter(j=>["PREPARED","CLAIMED","DISPATCHED","UNKNOWN"].includes(j.status)).length;
    // Conservative ASCII-equivalent allowance for full bounded receipt, event,
    // duplicate snapshot receipt, incident result and control record per active job.
    // Actual GAS quota/UTF-8 overhead still requires protected measurement.
    const noticeOutstanding=next.incidents.reduce((n,i)=>n+i.noticeSends.filter(x=>["RESERVED","UNKNOWN","PUBLISHED"].includes(x.status)).length,0);
    if(chunks(raw).length+24*outstanding+noticeOutstanding>maxChunks)fail("CF1_TERMINAL_BYTE_RESERVE");
  }
  return {
    checkCapacity,
    initialize:state=>port.withLock(()=>{if(port.keys().some(k=>k.startsWith(prefix)))fail("CF1_STATE_ALREADY_OR_PARTIAL");if(state.revision!==0)fail("CF1_GENESIS_REVISION");save(state);return load().state}),
    read:()=>port.withLock(()=>load().state),
    checkpoint:()=>port.withLock(()=>load()),
    compareAndSwap:(expected,next)=>port.withLock(()=>{const s=load().state;if(s.revision!==expected)return false;if(!nat(expected)||next.revision!==expected+1)fail("CF1_CAS_REVISION");checkCapacity(next);save(next);return true})
  };
}
