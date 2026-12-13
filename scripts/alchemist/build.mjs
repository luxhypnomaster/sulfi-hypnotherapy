// Assemble only the NEW GAS source; never push the old diary project source.
import {mkdirSync,readFileSync,writeFileSync,readdirSync} from 'node:fs';import {resolve} from 'node:path';import {createHash} from 'node:crypto';
const out=resolve(process.argv[2]||'build/alchemist');mkdirSync(out,{recursive:true});
const mvp=process.argv[3]==='--gas7-mvp',sourceSha=process.argv[4];
// v10 must remain reproducible for its immutable RESUME pin. The approved
// configuration-only migration can add Docs without changing the runtime SHA.
const docsV1=process.argv[5]==='--docs-v1';
if(process.argv[5]!==undefined&&(!mvp||!docsV1)||process.argv.length>6)throw Error('GAS7_BUILD_MODE_INVALID');
if(process.argv[3]!==undefined&&(!mvp||!/^[a-f0-9]{40}$/.test(sourceSha||'')))throw Error('GAS7_BUILD_MODE_INVALID');
const inputs=readdirSync('server/alchemist/src').filter(f=>f.endsWith('.js')).map(f=>['server/alchemist/src/'+f,f]);
inputs.push(['server/google_apps_script/vendor/jsrsasign.js','RsaVendor.js']);
const manifest={timeZone:'Etc/UTC',runtimeVersion:'V8',webapp:{executeAs:'USER_DEPLOYING',access:'ANYONE_ANONYMOUS'},dependencies:{enabledAdvancedServices:[{userSymbol:'Drive',version:'v3',serviceId:'drive'}]},oauthScopes:['https://www.googleapis.com/auth/drive','https://www.googleapis.com/auth/script.external_request']};
if(mvp&&(sourceSha!=='2b3554440d9092e90db0b96ab14d31a244af7bfb'||docsV1))
 manifest.dependencies.enabledAdvancedServices.push({userSymbol:'Docs',version:'v1',serviceId:'docs'});
const hashes={};
const readiness=JSON.parse(readFileSync('server/alchemist/deployment-readiness.json','utf8'));

for(const [path,name] of inputs){let text=readFileSync(path,'utf8');if(name==='RsaVendor.js')text=text.replaceAll('SulfiRsa','AlchemistRsa');writeFileSync(resolve(out,name),text);hashes[name]=createHash('sha256').update(text).digest('hex');}
if(mvp){
 const {buildMvpOverlay}=await import('../../server/alchemist/coordinator/build-dormant.mjs');
 const candidate=buildMvpOverlay(sourceSha);
 if(candidate.profile!=='gas7-mvp-overlay-v1'||candidate.sourceSha!==sourceSha||
    candidate.files.length!==2||!candidate.files.some(f=>f.name==='CoordinatorMvpBundle')||!candidate.files.some(f=>f.name==='RsaVendor'))
   throw Error('GAS7_MVP_BUILD_MISMATCH');
 for(const f of candidate.files){
  const name=f.name+'.js';writeFileSync(resolve(out,name),f.source);hashes[name]=createHash('sha256').update(f.source).digest('hex');
 }
}
writeFileSync(resolve(out,'appsscript.json'),JSON.stringify(manifest,null,2)+'\n');
writeFileSync(resolve(out,'SOURCE_HASHES.json'),JSON.stringify({fullSourceReady:readiness.fullSourceVerified===true,...(mvp?{profile:'gas7-mvp',sourceSha}:{}),files:hashes},null,2)+'\n');
console.log('GAS source assembled; source gate='+String(readiness.fullSourceVerified===true)+'; no cloud operations');
