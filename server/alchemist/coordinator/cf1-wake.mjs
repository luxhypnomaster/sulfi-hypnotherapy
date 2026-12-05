export function createCf1WakePlanner(contract){
  function plan(wakes,now,limit=20){
    if(!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(limit)||limit<1||limit>100||!Array.isArray(wakes)||wakes.length>256)throw Error("WAKE_INPUT");
    const map=new Map();
    for(const raw of wakes){const w=contract.wake(raw),key=w.scopeRef+":"+w.phase+":"+w.reason,old=map.get(key);
      if(old&&old.generation===w.generation&&contract.digest(old)!==contract.digest(w))throw Error("WAKE_CONFLICT");
      if(!old||w.generation>old.generation)map.set(key,w);
    }
    const p={CRITICAL:0,NORMAL:1,OPTIONAL:2};
    const all=[...map.values()],ready=all.filter(w=>w.nextWakeAt<=now).sort((a,b)=>a.deadlineAt-b.deadlineAt||p[a.priority]-p[b.priority]||a.nextWakeAt-b.nextWakeAt||a.scopeRef.localeCompare(b.scopeRef));
    const future=all.filter(w=>w.nextWakeAt>now).map(w=>w.nextWakeAt);
    return {ready:ready.slice(0,limit),missed:ready.filter(w=>w.deadlineAt<now).map(w=>w.scopeRef),deferred:Math.max(0,ready.length-limit),nextWakeAt:ready.length>limit?now:future.length?Math.min(...future):null};
  }
  return {plan};
}
