import {execFile} from 'node:child_process';
import {createHash,timingSafeEqual} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {fail} from './security.mjs';

export const driveProbePath='/_staging/ops/drive-probe';
const probeFile=fileURLToPath(new URL('../research/drive27.mjs',import.meta.url));
const fields={
 target:['verified'],
 'direct-upload-status':['http','redirect'],
 'direct-upload-range':['offset','length','http'],
 'independent-receipt':['checked','directUpload','bytes','sha256'],
 'private-byte-receipt':['checked','bytes','sha256','ranges'],
 'synthetic-cleanup':['checked','state'],
 'probe-failure-before-cleanup':['code'],
 'synthetic-cleanup-error':['syntheticFileId','code'],
 'session-shape':['code','queryKeys'],
 'private-uri-issue':['http'],
 'private-uri-unverified':['code'],
 'private-uri-anonymous-range':['http','byteMatch','partialAllowed','redirect','expiryVerified'],
 blocked:['code'],
};
function report(stdout) {
 return stdout.split('\n').filter(Boolean).slice(0,40).flatMap(line=>{
  let entry;
  try { entry=JSON.parse(line); } catch { return []; }
  if (!Object.hasOwn(fields,entry?.step)) return [];
  const safe={step:entry.step};
  for (const key of fields[entry.step]) {
   const value=entry[key];
   if (typeof value==='boolean' || Number.isSafeInteger(value) ||
       key==='sha256' && /^[a-f0-9]{64}$/.test(value ?? '') ||
       key==='queryKeys' && Array.isArray(value) && value.length<=10 &&
       value.every(name=>typeof name==='string' && /^[A-Za-z][A-Za-z_-]{0,29}$/.test(name)) ||
       key==='state' && (value==='deleted' || value==='absent') ||
       key==='code' && /^[A-Z][A-Z_]{2,64}$/.test(value ?? '') ||
       key==='syntheticFileId' && /^[A-Za-z0-9_-]{1,180}$/.test(value ?? '')) safe[key]=value;
  }
  return [safe];
 });
}

export function driveProbeControl(env,{clock=Date.now,launch=execFile}={}) {
 const expires=Number(env.P22_DRIVE_PROBE_UNTIL_MS);
 const digest=env.P22_DRIVE_PROBE_AUTH_SHA256;
 const mode=env.P22_DRIVE_PROBE_MODE;
 if (env.P22_ENVIRONMENT!=='staging' || !['private-only','private-uri'].includes(mode) ||
     env.P22_DRIVE_BOOTSTRAP==='enabled' || env.P22_STAGING_SYNTHETIC==='enabled' ||
     env.P22_STAGING_GOOGLE==='enabled' || !env.P22_STAGE26_DATABASE_URL ||
     !/^[a-f0-9]{64}$/.test(digest ?? '') || !Number.isSafeInteger(expires) ||
     expires<=clock() || expires>clock()+20*60_000) return null;
 let outcome;
 return (req,reply)=>{
  if (clock()>=expires) fail('DRIVE_PROBE_EXPIRED',403);
  const value=req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if (!value || !timingSafeEqual(createHash('sha256').update(value).digest(),Buffer.from(digest,'hex'))) {
   fail('DRIVE_PROBE_AUTH_REQUIRED',401);
  }
  if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0)!==0) {
   fail('DRIVE_PROBE_INVALID_REQUEST',422);
  }
  if (req.method==='GET') {
   if (!outcome) return reply(404,{status:'NOT_STARTED'});
   return reply(outcome.status==='RUNNING'?202:200,outcome);
  }
  if (req.method!=='POST') return reply(405,{error:'METHOD_NOT_ALLOWED'});
  if (outcome) return reply(409,{error:'DRIVE_PROBE_ALREADY_STARTED'});
  outcome={status:'RUNNING'};
  launch(process.execPath,[probeFile],{
   maxBuffer:128*1024,
   env:{...env,P22_DRIVE_PROBE:'synthetic-permanent-storage',P22_DRIVE_CREDENTIAL_SOURCE:'vault',
    P22_DRIVE_PROBE_PRIVATE_URI:mode==='private-uri'?'synthetic-only':'disabled',P22_DRIVE_PROBE_LINK:'disabled'},
  },(error,stdout)=>{
   const evidence=report(stdout);
   outcome={status:error?'FAILED':'FINISHED',evidence};
  });
  return reply(202,outcome);
 };
}
