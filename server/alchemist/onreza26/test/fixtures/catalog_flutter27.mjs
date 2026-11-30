// Isolated loopback fixture for the opt-in cross-runtime Flutter check.
import {createServer} from 'node:http';
import {once} from 'node:events';
import {handler} from '../../compute.mjs';
import {PostgresRepository} from '../../adapters/postgres.mjs';
import {fixture} from '../support.mjs';

if (process.env.P22_TEST_FLUTTER !== 'loopback-only') process.exit(2);

const sample = await fixture();
await sample.owner();
await sample.repo.publish(sample.claims(sample.session),{
 requestId:'flutter-probe',snapshot:sample.snapshot(),expectedRevision:0,
});
const audience='fixture-p22-app';
const repository=new PostgresRepository(sample.pool,{clock:sample.clock,googleAudience:audience});
const server = createServer(handler({
 repository,sessionKey:sample.key, enabled:true,clock:sample.clock,
 verifyGoogleIdentity:async token=>{
  if(token!=='fixture-google-device-token') {
   throw Object.assign(Error('Unauthorized'),{status:401,code:'AUTH_REQUIRED'});
  }
  return {iss:'https://accounts.google.com',aud:audience,sub:'fixture-google-reader',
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
