import {randomUUID} from 'node:crypto';

// Internal descriptor, never a signed token. Must be called under the same
// transaction and locks as verified enrollment or consumed renewal challenge.
export async function insertBoundAccess(c,{uid,iid,product,familyId,roleVersion,installationGeneration,requestId,now}) {
 const rv=Number(roleVersion),expiresAt=now+300;
 if(!Number.isSafeInteger(rv)||rv<1||!Number.isSafeInteger(now)||now<0||
    !Number.isSafeInteger(expiresAt)||!['MASTER','CLIENT'].includes(product))throw Error('IAM_ACCESS_STATE_INVALID');
 const sid=randomUUID(),scopes=['client:public'];
 await c.query(`INSERT INTO p22_stage26.sessions
  (sid,uid,iid,request_id,expires_at,role_version,scopes,installation_generation)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
  [sid,uid,iid,requestId,expiresAt,rv,JSON.stringify(scopes),installationGeneration]);
 await c.query('INSERT INTO p22_stage26.iam_access_bindings(sid,family_id,uid,iid) VALUES($1,$2,$3,$4)',
  [sid,familyId,uid,iid]);
 return {sid,uid,iid,product,roleVersion:rv,expiresAt,scopes};
}
