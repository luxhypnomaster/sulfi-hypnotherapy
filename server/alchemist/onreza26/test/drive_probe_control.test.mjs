import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import test from 'node:test';
import {driveProbeControl} from '../core/drive_probe_control.mjs';

test('Drive probe runs once with a bounded private-only capability and reports allowlisted evidence',()=>{
 const cap=randomBytes(32).toString('base64url');
 let now=200000,complete,launches=0;
 const env={P22_ENVIRONMENT:'staging',P22_STAGE26_DATABASE_URL:'fixture',
  P22_DRIVE_PROBE_MODE:'private-only',P22_DRIVE_PROBE_UNTIL_MS:'300000',
  P22_DRIVE_PROBE_AUTH_SHA256:createHash('sha256').update(cap).digest('hex'),
  P22_DRIVE_PROBE_LINK:'allow-synthetic-only'};
 const params={clock:()=>now,launch:(_program,args,options,done)=>{
  launches++;
  assert.match(args[0],/drive27\.mjs$/);
  assert.equal(options.env.P22_DRIVE_CREDENTIAL_SOURCE,'vault');
  assert.equal(options.env.P22_DRIVE_PROBE_LINK,'disabled');
  assert.equal(options.env.P22_DRIVE_PROBE_PRIVATE_URI,'disabled');
  complete=done;
 }};
 assert.equal(driveProbeControl({...env,P22_DRIVE_BOOTSTRAP:'enabled'},params),null);
 assert.equal(driveProbeControl({...env,P22_ENVIRONMENT:'production'},params),null);
 const probe=driveProbeControl(env,params);
 const invoke=(method,authorization='Bearer '+cap,headers={})=>probe({method,
  headers:{authorization,...headers}},(status,body)=>({status,body}));
 assert.throws(()=>invoke('POST','Bearer invalid'),{code:'DRIVE_PROBE_AUTH_REQUIRED'});
 assert.throws(()=>invoke('POST',undefined,{'content-length':'1'}),{code:'DRIVE_PROBE_INVALID_REQUEST'});
 assert.equal(invoke('GET').status,404);
 assert.equal(invoke('POST').status,202);
 assert.equal(invoke('POST').status,409);
 assert.equal(invoke('GET').status,202);
 complete(null,'{"step":"synthetic-cleanup","state":"deleted","secret":"not for evidence"}\n');
 assert.deepEqual(invoke('GET'),{status:200,body:{status:'FINISHED',evidence:[{step:'synthetic-cleanup',state:'deleted'}]}});
 now=300000;
 assert.throws(()=>invoke('GET'),{code:'DRIVE_PROBE_EXPIRED'});
 assert.equal(launches,1);

 now=200000;
 const uriProbe=driveProbeControl({...env,P22_DRIVE_PROBE_MODE:'private-uri'},{clock:()=>now,
  launch:(_program,_args,options,done)=>{
   assert.equal(options.env.P22_DRIVE_PROBE_PRIVATE_URI,'synthetic-only');
   assert.equal(options.env.P22_DRIVE_PROBE_LINK,'disabled');
   done(null,'{"step":"private-uri-anonymous-range","byteMatch":true,"uri":"not for evidence"}');
  }});
 const auth={authorization:'Bearer '+cap};
 uriProbe({method:'POST',headers:auth},()=>{});
 assert.deepEqual(uriProbe({method:'GET',headers:auth},(_status,body)=>body).evidence,
  [{step:'private-uri-anonymous-range',byteMatch:true}]);
});
