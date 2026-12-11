import {randomUUID} from 'node:crypto';

// All authoritative trust mutations share this ordering fence. It is not a
// substitute for the independent, externally durable recovery highwater.
export async function lockSecurityRevision(c) {
 const {rows}=await c.query("SELECT revision,recovery_status FROM p22_stage26.iam_security_state WHERE scope='global' FOR UPDATE");
 if(rows.length!==1||rows[0].recovery_status!=='READY'){
  const e=new Error('IAM_RECOVERY_CLOSED');e.code='IAM_RECOVERY_CLOSED';e.status=503;throw e;
 }
 return String(rows[0].revision);
}
export async function appendSecurityMutation(c,{eventType,actorUid,subjectUid=null,iid=null,reasonCode}) {
 const {rows}=await c.query(`UPDATE p22_stage26.iam_security_state SET revision=revision+1,updated_at=CURRENT_TIMESTAMP
 WHERE scope='global' AND recovery_status='READY' RETURNING revision`);
 if(rows.length!==1)throw Error('IAM_SECURITY_STATE_MISSING');
 await c.query(`INSERT INTO p22_stage26.iam_security_events
 (event_id,event_type,security_revision,actor_uid,subject_uid,iid,reason_code)
 VALUES($1,$2,$3,$4,$5,$6,$7)`,[randomUUID(),eventType,rows[0].revision,actorUid,subjectUid,iid,reasonCode]);
 return String(rows[0].revision);
}
