// Protected operator only; no HTTP route, no arbitrary SQL, no new service.
// Uses the same existing hosted configuration and trusted credentials as
// compute.mjs. Do not execute from an unverified environment.
import {Pool} from 'pg';
import {createHostedMvpBindings} from './research/iam/mvp_host_bindings.mjs';
import {createHostedMvpRuntime} from './research/iam/p22_iam_candidate.mjs';
const fail=code=>{throw Error(code);};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
async function main(){
 const env=process.env,[action,...args]=process.argv.slice(2);
 const actions={'qualify-startup':'qualifyStartup','initialize':'initialize','inspect':'inspect','open':'open',
  'reconcile-open':'reconcileOpen','close':'close','reconcile-close':'reconcileClose',
  'finish-confirmed-close':'finishConfirmedClose','list-pending':'listPending','submit-pending':'submitPending'};
 if(!Object.hasOwn(actions,action)||args.length!==(['qualify-startup','initialize','submit-pending'].includes(action)?1:0)||
  args.some(x=>!id(x)))fail('IAM_CONTROL_USAGE');
 if(env.P22_IAM_R1!=='enabled'||env.P22_ENVIRONMENT!=='staging'||env.P22_STAGING_SYNTHETIC==='enabled'||
  env.P22_STAGING_GOOGLE==='enabled'||env.P22_E0_PROFILE||env.P22_DRIVE_BOOTSTRAP==='enabled'||
  env.P22_MIGRATION_MODE==='window'||env.P22_ADMIN_IAM_WRITES==='enabled')fail('IAM_R1_HOSTED_ADMISSION_REQUIRED');
 let expectedDatabase;
 try{const u=new URL(env.P22_STAGE26_DATABASE_URL);if(['postgres:','postgresql:'].includes(u.protocol))expectedDatabase=decodeURIComponent(u.pathname.slice(1));}catch{}
 if(!id(expectedDatabase))fail('STAGING_CONFIG_REQUIRED');
 const pool=new Pool({connectionString:env.P22_STAGE26_DATABASE_URL,max:2,connectionTimeoutMillis:5000,idleTimeoutMillis:1000});
 try{
  const bindings=await createHostedMvpBindings(env,{pool,expectedDatabase});
  const candidate=createHostedMvpRuntime(env,{...bindings,pool,expectedDatabase});
  const result=await candidate.control[actions[action]](...args);
  console.log(JSON.stringify({action,result}));
 }finally{await pool.end();}
}
try{await main();}
catch(e){
 const code=/^[A-Z][A-Z0-9_]{2,70}$/.test(e?.code??'')?e.code:
  /^[A-Z][A-Z0-9_]{2,70}$/.test(e?.message??'')?e.message:'IAM_CONTROL_FAILED';
 console.error(JSON.stringify({status:'BLOCKED',code}));process.exitCode=1;
}
