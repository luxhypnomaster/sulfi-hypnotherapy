// Server-side validation of new IAM sessions. Never a replacement for protected
// OWNER configuration, role/operation ACL, consent, or existing signature checks.
// Every caller must run this inside its actual transaction; mutations retain locks
// until commit. Missing bindings never fall back to legacy session trust.
export async function assertBoundSession(client,claims,now) {
 const denied=()=>{const e=new Error('SESSION_REVOKED');e.code='SESSION_REVOKED';e.status=403;throw e;};
 if(!claims || typeof claims.sid!=='string' || typeof claims.sub!=='string' ||
    typeof claims.iid!=='string' || !Number.isSafeInteger(claims.rv) ||
    !Number.isSafeInteger(now))denied();
 const {rows}=await client.query(`SELECT s.sid,i.product
 FROM p22_stage26.sessions s
 JOIN p22_stage26.iam_access_bindings b ON b.sid=s.sid AND b.uid=s.uid AND b.iid=s.iid
 JOIN p22_stage26.iam_session_families f ON f.family_id=b.family_id AND f.uid=s.uid AND f.iid=s.iid
 JOIN p22_stage26.iam_trust_links l ON l.uid=s.uid AND l.iid=s.iid
 JOIN p22_stage26.iam_installation_identity i ON i.iid=s.iid
 JOIN p22_stage26.installations anchor ON anchor.iid=s.iid
 JOIN p22_stage26.installation_security x ON x.iid=s.iid
 JOIN p22_stage26.iam_user_security u ON u.uid=s.uid
 JOIN p22_stage26.authority a ON a.uid=s.uid
 JOIN p22_stage26.iam_security_state recovery ON recovery.scope='global' AND recovery.recovery_status='READY'
 WHERE s.sid=$1 AND s.uid=$2 AND s.iid=$3 AND s.role_version=$4 AND a.role_version=$4
 AND s.expires_at>$5 AND NOT s.revoked
 AND f.revoked_at IS NULL AND l.status='ACTIVE' AND l.revision=f.trust_revision
 AND NOT x.blocked AND NOT u.blocked
 AND x.generation=f.installation_generation AND x.generation=s.installation_generation
 AND u.generation=f.user_generation AND i.key_version=f.key_version
 AND i.product IN ('MASTER','CLIENT') AND i.device_mode='PERSONAL'
 FOR SHARE OF s,b,f,l,i,anchor,x,u,a`,[claims.sid,claims.sub,claims.iid,claims.rv,now]);
 if(rows.length!==1)denied();
 return {product:rows[0].product};
}
