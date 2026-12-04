// Test only: run under a bounded, unprivileged Linux container.
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import {createLocalAttestationRunner} from './android_attestation.mjs';
import {createStrictIamHandler} from './strict_runtime.mjs';
import pg from 'pg';
import yauzl from 'yauzl';
assert.equal(typeof createStrictIamHandler,'function');
assert.equal(typeof pg.Pool,'function');
assert.equal(typeof yauzl.open,'function');
const bundle=resolve(process.argv[2]),testClasses=resolve(process.argv[3]),fixture=resolve(process.argv[4]);
const javaPath=bundle+'/jre/bin/java',classpath=bundle+'/lib/*';
const cpu=readFileSync('/sys/fs/cgroup/cpu.max','utf8').trim();
const memory=Number(readFileSync('/sys/fs/cgroup/memory.max','utf8').trim());
assert.equal(memory,256*1024*1024);
const [quota,period]=cpu.split(' ').map(Number);assert.equal(quota/period,0.25);
const pids=Number(readFileSync('/sys/fs/cgroup/pids.max','utf8').trim());assert.equal(pids,512);
const measure=()=>Number(readFileSync('/sys/fs/cgroup/memory.current','utf8').trim());
const peak=()=>Number(readFileSync('/sys/fs/cgroup/memory.peak','utf8').trim());
const rss=pid=>{try{return Number(/VmRSS:\s+(\d+) kB/.exec(readFileSync('/proc/'+pid+'/status','utf8'))?.[1]??0)*1024}catch{return 0}};
const children=()=>readdirSync('/proc').filter(x=>/^\d+$/.test(x)).filter(x=>{
 try{return Number(/PPid:\s+(\d+)/.exec(readFileSync('/proc/'+x+'/status','utf8'))?.[1])===process.pid}catch{return false}
});
const startMemory=measure();
let maxCombined=0,maxChild=0;
const sampler=setInterval(()=>{
 const child=children().reduce((n,p)=>n+rss(p),0);
 maxChild=Math.max(maxChild,child);maxCombined=Math.max(maxCombined,rss(process.pid)+child);
},20);sampler.unref();
const runner=createLocalAttestationRunner({javaPath,classpath});
const certificates=[...readFileSync(fixture,'utf8').matchAll(/-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/g)].map(m=>m[1].replace(/\s/g,''));
assert.ok(certificates.length>=3);
const denyInput={certificates,expectedNonce:Buffer.alloc(32,31).toString('base64url'),revokedSerials:[]};
const elapsed=[];
try{
 for(let i=0;i<3;i++){
  const started=performance.now();
  // Actual production class rejects historical fixture/wrong nonce with real clock.
  assert.deepEqual(await runner(denyInput),{status:'DENIED'});
  elapsed.push(Math.round(performance.now()-started));
 }
 // Verify positive path at valid fixture time with a separate non-shipping
 // test class; never permit historical time in production.
 const t=performance.now();
 await new Promise((ok,bad)=>{
  const child=spawn(javaPath,['-Xms16m','-Xmx96m','-XX:ActiveProcessorCount=1','-cp',classpath+':'+testClasses,'alchemist.iam.PackagingFixtureProbe',fixture],
   {stdio:['ignore','pipe','ignore'],env:{LANG:'C.UTF-8'}});
  let s='';const timer=setTimeout(()=>child.kill('SIGKILL'),30000);
  child.stdout.on('data',d=>s+=d);
  child.once('error',bad);
  child.once('close',code=>{clearTimeout(timer);code===0&&s.trim()==='FIXTURE_PASS'?ok():bad(Error('FIXTURE_FAILED'));});
 });
 const fixtureMs=Math.round(performance.now()-t);
 assert.equal(children().length,0,'no persistent verifier subprocess');
 const report={cpu,limitBytes:memory,pidsLimit:pids,nodeBaselineRssBytes:rss(process.pid),cgroupBaselineBytes:startMemory,
  combinedPeakRssBytes:maxCombined,childPeakRssBytes:maxChild,cgroupPeakBytes:peak(),denyMs:elapsed,fixtureThreeChecksMs:fixtureMs,
  noRemainingChild:true};
 console.log('IAM_PACK_BENCH='+JSON.stringify(report));
 assert.ok(maxChild>0&&maxCombined>0);
 assert.ok(elapsed.every(ms=>ms<12000));
}finally{clearInterval(sampler);}
