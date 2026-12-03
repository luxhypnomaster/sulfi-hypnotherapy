import assert from 'node:assert/strict';
import {generateKeyPairSync, sign} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import test from 'node:test';
import {OAuth2Client} from 'google-auth-library';
import {createGoogleIdentityVerifier, googleIssuer, parseOwnerSubjects} from '../adapters/google_identity.mjs';
import {PostgresRepository} from '../adapters/postgres.mjs';
import {handler, start} from '../compute.mjs';
import {fixture} from './support.mjs';

test('verified Google signature binds issuer, audience, subject and current SQL authority', async t => {
 const data = await fixture();
 t.after(() => data.close());
 const audience = 'fixture.apps.googleusercontent.com';
 const {publicKey, privateKey} = generateKeyPairSync('rsa', {modulusLength: 2048});
 const client = new OAuth2Client();
 // Test the real library verifier against an isolated certificate authority.
 client.getFederatedSignonCertsAsync = async () => ({
  certs: {fixture: publicKey.export({type:'spki',format:'pem'})},
  format: 'PEM',
 });
 const verifyGoogleIdentity = createGoogleIdentityVerifier({audience, client});
 const repo = new PostgresRepository(data.pool,{
  googleAudience: audience, ownerSubjects: parseOwnerSubjects('["owner-sub"]'),
 });
 const server = createServer(handler({env:{P22_SERVICE_MODE:'NORMAL'},repository: repo, sessionKey: data.key, enabled: true, verifyGoogleIdentity}));
 t.after(() => new Promise(resolve => server.close(resolve)));
 server.listen(0,'127.0.0.1');
 await once(server,'listening');

 const now = Math.floor(Date.now()/1000);
 function token(changes = {}) {
  const pack = v => Buffer.from(JSON.stringify(v)).toString('base64url');
  const payload = {
   iss:'accounts.google.com', aud:audience, sub:'owner-sub', email_verified:true, iat:now, exp:now+60, ...changes,
  };
  const body = pack({alg:'RS256',kid:'fixture',typ:'JWT'}) + '.' + pack(payload);
  return body + '.' + sign('RSA-SHA256',Buffer.from(body),privateKey).toString('base64url');
 }
 const post = async (path, proof, body) => {
  const result = await fetch('http://127.0.0.1:'+server.address().port+path,{
   method:'POST',headers:{Authorization:'Bearer '+proof},body:JSON.stringify(body),
  });
  return {status:result.status,...await result.json()};
 };
 const restore = (proof, installationId = 'owner-install', requestId = 'r1') =>
  post('/_staging/session/google',proof,{installationId,requestId});
 const owner = await restore(token());
 assert.equal(owner.status,200);
 assert.equal(owner.role,'OWNER');
 assert.equal(owner.expiresAt,(now+60)*1000);
 assert.equal((await restore(token())).uid,owner.uid);
 assert.equal((await restore(token({aud:'other.apps.googleusercontent.com'}))).status,401);
 assert.equal((await restore(token({exp:now-1}))).status,401);
 assert.equal((await restore(token({email_verified:false}))).status,401);
 const forged = token().split('.');
 forged[2] = (forged[2][0] === 'A' ? 'B' : 'A') + forged[2].slice(1);
 assert.equal((await restore(forged.join('.'))).status,401);
 assert.equal((await restore(token({sub:'client-sub'}))).error,'INSTALLATION_OWNER_MISMATCH');
 const signedClient = await restore(token({sub:'client-sub'}),'client-install','r2');
 assert.equal(signedClient.role,'CLIENT');
 await data.pool.query("UPDATE p22_stage26.authority SET role='OWNER' WHERE uid=$1",[signedClient.uid]);
 assert.equal((await restore(token({sub:'client-sub'}),'client-install','r3')).role,'CLIENT');
 const nonOwner = new PostgresRepository(data.pool,{googleAudience:audience,ownerSubjects:['another-owner']});
 const decode = token => JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
 assert.equal((await nonOwner.session(decode(owner.token).sid)).role,'CLIENT');
 assert.equal((await repo.session(data.session.sid)).revoked,true);
 assert.equal((await post('/_staging/session/restore',data.token(),{})).error,'IDENTITY_MODE_DENIED');
 assert.equal((await post('/_staging/catalog/sql-head',data.token(),{scope:'client:public'})).status,401);
});

test('Google and synthetic modes cannot share a process and no owner config opens no routes', async () => {
 await assert.rejects(start({P22_STAGING_SYNTHETIC:'enabled',P22_STAGING_GOOGLE:'enabled'}),{code:'IDENTITY_MODE_CONFLICT'});
 for (const input of [undefined,'[]','["same","same"]','["mail@example.com"]']) {
  assert.throws(() => parseOwnerSubjects(input),{code:'OWNER_PRINCIPALS_REQUIRED'});
 }
});

test('migration operation denies unauthorized or expired calls before the repository', async () => {
 const {createHash, randomBytes} = await import('node:crypto');
 const {migrationOperation} = await import('../core/staging_migration.mjs');
 const token = randomBytes(32).toString('base64url');
 const sha256 = createHash('sha256').update(token).digest('hex');
 let calls = 0, now = 1000;
 const invoke = migrationOperation({
  repository: {async migrate(){ calls++; }},
  sha256, until: 173800, clock: () => now,
 });
 await assert.rejects(invoke(undefined),{code:'MIGRATION_AUTH_REQUIRED'});
 assert.equal(calls,0);
 assert.equal((await invoke(token)).status,'SCHEMA_MIGRATED');
 now = 4600;
 assert.equal((await invoke(token)).status,'SCHEMA_MIGRATED');
 now = 173800;
 await assert.rejects(invoke(token),{code:'MIGRATION_WINDOW_CLOSED'});
 assert.equal(calls,2);
});

test('the runtime synthetic window expires before credentials or SQL are accessed', async t => {
 let now=1000;
 const server = createServer(handler({env:{P22_SERVICE_MODE:'NORMAL'},enabled:true,repository:{},syntheticUntil:173800,clock:()=>now}));
 t.after(() => new Promise(resolve => server.close(resolve)));
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 const restore=()=>fetch('http://127.0.0.1:'+server.address().port+'/_staging/session/restore',{method:'POST'});
 assert.equal((await restore()).status,401);
 now=4600;
 assert.equal((await restore()).status,401);
 now=173800;
 const response=await restore();
 assert.equal(response.status,403);
 assert.equal((await response.json()).error,'STAGING_WINDOW_CLOSED');
});
