// Isolated loopback fixture for the opt-in cross-runtime Flutter check.
import {createServer} from 'node:http';
import {once} from 'node:events';
import {handler} from '../../compute.mjs';
import {fixture} from '../support.mjs';

if (process.env.P22_TEST_FLUTTER !== 'loopback-only') process.exit(2);

const sample = await fixture();
await sample.owner();
await sample.repo.publish(sample.claims(sample.session),{
 requestId:'flutter-probe',snapshot:sample.snapshot(),expectedRevision:0,
});
const server = createServer(handler({
 repository:sample.repo,identityKey:sample.identityKey,sessionKey:sample.key,
 enabled:true,clock:sample.clock,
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
console.log(JSON.stringify({port:server.address().port,token:sample.token()}));
