import {randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {handler} from '../../compute.mjs';
import {PostgresRepository} from '../../adapters/postgres.mjs';
import {AdminV1} from '../../adapters/admin_v1.mjs';
import {fail} from '../../core/security.mjs';
import {fixture} from '../support.mjs';

// Isolated loopback fixture only: no production endpoint, OAuth or actual accounts.
if (process.env.P22_TEST_FLUTTER !== 'loopback-only') process.exit(2);
const sample=await fixture();
await sample.repo.migrate({adminV1:true});
const audience='fixture-p22-g8';
const owners=['fixture-owner-a','fixture-owner-b'];
const subjects=[...owners,'fixture-lead','fixture-editor','fixture-other'];
const repository=new PostgresRepository(sample.pool,{
 clock:sample.clock,googleAudience:audience,ownerSubjects:owners,
 adminV1:true,iamLookupKey:randomBytes(32),
});
const adminV1=new AdminV1(repository,{key:sample.key,iamWritesEnabled:true});
const app=handler({env:{P22_SERVICE_MODE:'NORMAL'},repository,sessionKey:sample.key,enabled:true,clock:sample.clock,adminV1,
 verifyGoogleIdentity:async subject=>{
  if(!subjects.includes(subject)) fail('AUTH_REQUIRED',401);
  return {iss:'https://accounts.google.com',kind:'google-identity',aud:audience,sub:subject,
   exp:sample.clock()+260,email:subject+'@sample.invalid'};
 },
});
const server=createServer(app);
server.listen(0,'127.0.0.1');
await once(server,'listening');
process.stdin.resume();
process.stdin.once('end',async()=>{
 server.closeAllConnections();
 await new Promise(resolve=>server.close(resolve));
 await sample.close();
});
console.log(JSON.stringify({port:server.address().port,now:sample.clock()*1000}));
