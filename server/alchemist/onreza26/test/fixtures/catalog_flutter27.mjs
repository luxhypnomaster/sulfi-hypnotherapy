// Isolated loopback fixture for the opt-in cross-runtime Flutter check.
import {createServer} from 'node:http';
import {once} from 'node:events';
import {handler} from '../../compute.mjs';
import {StagingAdmin} from '../../adapters/staging_admin.mjs';
import {PostgresRepository} from '../../adapters/postgres.mjs';
import {fixture} from '../support.mjs';

if (process.env.P22_TEST_FLUTTER !== 'loopback-only') process.exit(2);

const sample = await fixture();
await sample.owner();
await sample.repo.publish(sample.claims(sample.session),{
 requestId:'flutter-probe',snapshot:sample.snapshot(),expectedRevision:0,
});
const audience='fixture-p22-app';
const repository=new PostgresRepository(sample.pool,{clock:sample.clock,googleAudience:audience,ownerSubjects:['fixture-google-admin']});
const server = createServer(handler({env:{P22_SERVICE_MODE:'NORMAL'},
 repository,admin:new StagingAdmin(repository),sessionKey:sample.key, enabled:true,clock:sample.clock,
 verifyGoogleIdentity:async token=>{
  const sub=new Map([['fixture-google-device-token','fixture-google-reader'],
   ['fixture-google-admin-token','fixture-google-admin']]).get(token);
  if(!sub) {
   throw Object.assign(Error('Unauthorized'),{status:401,code:'AUTH_REQUIRED'});
  }
  return {iss:'https://accounts.google.com',aud:audience,sub,
   kind:'google-identity',exp:sample.clock()+240};
 },
}));
server.listen(0,'127.0.0.1');
await once(server,'listening');
let closed = false;
async function close() {
 if (closed) return;
 closed = true;
 server.closeAllConnections();
 await new Promise(resolve => server.close(resolve));
 await sample.close();
}
process.stdin.resume();
process.stdin.on('end',close);
console.log(JSON.stringify({port:server.address().port,now:sample.clock()*1000}));
