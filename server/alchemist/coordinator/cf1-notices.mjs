export function createCf1Notices(contract){
  const MIN=60000,interval=3*MIN,cap=15*MIN;
  // Projection from committed incident history. Delivery is never inferred.
  function project(row,now){
    const {state:s,ref}=row,history=s.history,items=[];
    const kinds=new Set(["INCIDENT_CONFIRMED","DIAGNOSIS_CONFIRMED","PROPOSAL","ATTEMPT_STARTED","ATTEMPT_RESULT","ATTEMPT_UNKNOWN","INCIDENT_RESOLVED","INCIDENT_EXHAUSTED","INCIDENT_CANCELLED","OPERATOR_HOLD","OPERATOR_CANCEL","OPERATOR_RESUME","OPERATOR_TAKE_CONTROL","OPERATOR_POSTPONE","OPERATOR_EXECUTE_NOW"]);
    for(let i=0;i<history.length;i++){
      const h=history[i];if(!kinds.has(h.kind))continue;
      const noticeId=h.kind==="PROPOSAL"?"proposal":"n-"+i;
      const updates=history.filter(x=>x.noticeId===noticeId&&x.kind.startsWith("NOTIFICATION_"));
      const delivered=updates.some(x=>x.kind==="NOTIFICATION_DELIVERED"),read=updates.some(x=>x.kind==="NOTIFICATION_READ");
      const attempts=updates.filter(x=>x.kind==="NOTIFICATION_ATTEMPTED");
      const last=attempts.at(-1),cutoff=h.at+cap,due=last?last.at+interval:h.at;
      const nextAt=delivered||attempts.length>=5||now>=cutoff||due>=cutoff?null:due;
      items.push({noticeId,noticeRef:"notice-"+contract.digest({incidentRef:ref,noticeId}),kind:h.kind,at:h.at,attempt:h.attempt??null,outcome:h.outcome??null,nextRecoveryAt:h.nextAt??null,deliveryStatus:delivered?"DELIVERED":now>=cutoff||attempts.length>=5||updates.some(x=>x.kind==="NOTIFICATION_FAILED")?"FAILED":attempts.length?"ATTEMPTED":updates.some(x=>x.kind==="NOTIFICATION_PUBLISHED")?"PUBLISHED":"PENDING",read,attemptCount:attempts.length,nextAt,deadlineAt:cutoff});
    }
    return items;
  }
  function wakes(row,now){
    return project(row,now).filter(n=>n.nextAt!==null).map(n=>({scopeRef:n.noticeRef,phase:"NOTIFICATION",reason:"NOTICE_DUE",nextWakeAt:n.nextAt,deadlineAt:n.deadlineAt,generation:row.state.revision+1,priority:"CRITICAL"}));
  }
  return {project,wakes};
}
