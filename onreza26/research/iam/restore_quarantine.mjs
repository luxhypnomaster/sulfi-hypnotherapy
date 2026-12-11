// Isolated IAM-specific restore hook, run inside the SAME transaction as
// known base backup/restore quarantine, before any target can be exposed.
// Caller must already isolate the target and stop old writers. This hook never
// opens the gate, accepts an old local revision as fresh, or reconciles authority.
export async function quarantineRestoredIam(c,{operations=false}={}){
 const row=await c.query(`UPDATE p22_stage26.iam_security_state SET recovery_status='QUARANTINED',updated_at=CURRENT_TIMESTAMP
 WHERE scope='global' RETURNING revision`);
 if(row.rows.length!==1)throw Error('IAM_RESTORE_STATE_MISSING');
 await c.query('DELETE FROM p22_stage26.iam_stepup_challenges');
 await c.query('DELETE FROM p22_stage26.iam_resume_challenges');
 await c.query('DELETE FROM p22_stage26.iam_enrollment_challenges');
 await c.query('DELETE FROM p22_stage26.iam_rate_windows');
 await c.query('UPDATE p22_stage26.iam_session_families SET revoked_at=CURRENT_TIMESTAMP WHERE revoked_at IS NULL');
 await c.query('UPDATE p22_stage26.sessions SET revoked=true,version=version+1 WHERE NOT revoked');
 await c.query('DELETE FROM p22_stage26.iam_access_bindings');
 if(operations){
  await c.query('UPDATE p22_stage26.package_admissions SET cancelled=true WHERE NOT cancelled');
  await c.query('UPDATE p22_stage26.v2_plans SET cancelled=true WHERE NOT cancelled');
 }
 // Preserve historical revision, trust and block facts for independent recovery
 // reconciliation. Existing base quarantine still downgrades roles, blocks
 // installations and removes leases/outbox; neither routine login nor a
 // restored counter authorizes opening this gate.
 return {recoveryStatus:'QUARANTINED',archivedRevision:String(row.rows[0].revision)};
}
