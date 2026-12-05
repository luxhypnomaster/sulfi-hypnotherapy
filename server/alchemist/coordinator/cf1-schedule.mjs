export function createCf1Schedule(contract){
  const fail=c=>{throw Error(c)},nat=x=>Number.isSafeInteger(x)&&x>=0;
  function dailyOccurrence({scheduleId,scope,localDate,localMinute,deadlineMinutes,policyRevision}){
    if(typeof localDate!=="string"||!/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(localDate)||!nat(localMinute)||localMinute>=1440||!nat(deadlineMinutes)||deadlineMinutes<1||deadlineMinutes>10080)fail("SCHEDULE_INPUT");
    const [y,m,d]=localDate.split("-").map(Number),day=Date.UTC(y,m-1,d);
    if(!Number.isFinite(day)||new Date(day).toISOString().slice(0,10)!==localDate)fail("SCHEDULE_DATE");
    const dueAt=day+(localMinute-180)*60000;
    return contract.occurrence({scheduleId,scope,timezone:"UTC+03:00",occurrenceKey:"d-"+localDate,dueAt,deadlineAt:dueAt+deadlineMinutes*60000,policyRevision});
  }
  function dueProjection(x,now){
    if(!x||!x.occurrence||!nat(now)||!nat(x.validUntil)||x.operationType!=="backup.tick"||typeof x.targetRef!=="string"||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x.targetRef)||typeof x.proofRef!=="string"||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x.proofRef))fail("BACKUP_DUE_PROJECTION");
    const o=contract.occurrence(x.occurrence);
    if(x.validUntil<=now)return {kind:"STALE",occurrence:o};
    const operationId="op-"+contract.digest({kind:"backup",scope:o.scope,scheduleId:o.scheduleId,occurrenceKey:o.occurrenceKey});
    return {kind:o.dueAt>now?"FUTURE":"DUE",operationId,occurrence:o,targetRef:x.targetRef,proofRef:x.proofRef,missed:o.deadlineAt<now};
  }
  function wakes(projections,now){
    if(!Array.isArray(projections)||projections.length>64)fail("SCHEDULE_LIMIT");
    const out=[],alerts=[],seen=new Set();
    for(const x of projections){const d=dueProjection(x,now),o=d.occurrence,key=contract.digest({scope:o.scope,scheduleId:o.scheduleId,occurrenceKey:o.occurrenceKey});
      if(seen.has(key))fail("DUPLICATE_OCCURRENCE");seen.add(key);
      if(d.kind==="STALE"){alerts.push({occurrenceKey:o.occurrenceKey,reason:"STALE"});continue}
      if(d.missed)alerts.push({operationId:d.operationId,reason:"DEADLINE_MISSED"});
      out.push({scopeRef:d.operationId,phase:"BACKUP_DUE",reason:"ABSOLUTE_OCCURRENCE",nextWakeAt:o.dueAt,deadlineAt:o.deadlineAt,generation:o.policyRevision,priority:"NORMAL"});
    }
    return {wakes:out,alerts};
  }
  return {dailyOccurrence,dueProjection,wakes};
}
