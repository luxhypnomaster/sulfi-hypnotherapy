import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createReadTransport,inspectDatabase} from './p22-preflight.mjs';
import {inspectStage1Sql} from './p22-sql-check.mjs';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const temp=process.env.RUNNER_TEMP,sha=process.env.GITHUB_SHA;
if(process.env.GITHUB_REPOSITORY!=='luxhypnomaster/sulfi-hypnotherapy'||process.env.GITHUB_REF!=='refs/heads/main'||!/^[a-f0-9]{40}$/.test(sha||'')||!temp)throw Error('SQL_TRUSTED_RUNNER_REQUIRED');
const key=process.env.P22_ONREZA_CONFIG_TOKEN;delete process.env.P22_ONREZA_CONFIG_TOKEN;
const report={version:1,mode:'P22-SQL-READONLY',installerSha:sha,observedAt:Date.now(),state:'BLOCKED',priorWriterFence:'NOT_ATTESTED',isolation:'NOT_ATTESTED'};
try{
 const {Client}=createRequire(join(temp,'p22-sql-tool','package.json'))('pg');
 const read=createReadTransport({fetcher:fetch,credentials:{config:key},wait:async n=>new Promise(r=>setTimeout(r,n*1000)),timeoutSignal:n=>AbortSignal.timeout(n)});
 Object.assign(report,await inspectDatabase(read,'config',null,hash,material=>inspectStage1Sql(material,{makeClient:cfg=>new Client(cfg),hash})));
}catch(e){
 const code=e?.message;
 report.code=typeof code==='string'&&/^(SQL_|DATABASE_|CREDENTIAL_|PATH_DENIED|HTTP_|TRANSPORT_|RESPONSE_)[A-Z0-9_]{1,80}$/.test(code)?code:'SQL_CHECK_UNKNOWN';
}
const dir=join(temp,'alchemist-sql');mkdirSync(dir,{recursive:true,mode:0o700});
writeFileSync(join(dir,'P22_SQL.json'),JSON.stringify(report),{mode:0o600});
console.log('P22_SQL_'+report.state+': '+report.code);
if(report.state!=='PASS')process.exitCode=78;
