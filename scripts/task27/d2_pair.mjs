// D2 owner-only candidate helper. Dormant until reviewed and separately authorized.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
const REPO="luxhypnomaster/sulfi-hypnotherapy",
      CERT="0b7435682d27200e630d5837d40457fa64e905d8c43c4ea692c7e1a2d810afc6",
      IDS={"master":"ru.sulfi.sulfi_hypnotherapy","client":"ru.sulfi.sulfi_hypnotherapy.clienttest"},
      P22="protocol22-staging-protokol22.onreza.app",
      FLUTTER="c197ca5199e9ee5661e865596c9c07294dfab51c",
      FLAGS=["SULFI_PROJECT22","SULFI_METADATA_V1","SULFI_P22_CATALOG_READ","SULFI_P22_FILES_V2","SULFI_P22_PACKAGE_MEDIA","SULFI_P22_ADMIN_READ","SULFI_P22_ADMIN_V1","SULFI_P22_ADMIN_IAM_WRITES","SULFI_P22_CLIENT_EVENTS","SULFI_P22_EVENT_POLICY_APPROVED"],
      KEYS=["SULFI_TEST_KEYSTORE_BASE64","SULFI_TEST_STORE_PASSWORD","SULFI_TEST_KEY_ALIAS","SULFI_TEST_KEY_PASSWORD"];
function need(ok,code){if(!ok)throw new Error(code);}

function exactKeys(v,keys){return v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join("|")===[...keys].sort().join("|");}

function validatePlan(p){
 need(exactKeys(p,["sourceSHA","versionCode","versionName","legacyApi","googleWebClientId","p22Host","flags","d1Evidence"]),"PLAN_FIELDS");
 need(/^[a-f0-9]{40}$/.test(p.sourceSHA??""),"SOURCE_SHA");
 need(Number.isSafeInteger(p.versionCode)&&p.versionCode>29&&p.versionCode<=2100000000,"VERSION_CODE");
 need(typeof p.versionName==="string"&&/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(p.versionName),"VERSION_NAME");
 need(typeof p.legacyApi==="string"&&/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(p.legacyApi),"LEGACY_ENDPOINT");
 need(typeof p.googleWebClientId==="string"&&/^\d+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(p.googleWebClientId),"GOOGLE_AUDIENCE");
 need(p.p22Host===P22,"P22_TARGET");
 need(exactKeys(p.flags,["master","client"]),"EDITION_FLAGS");
 for(const e of Object.keys(IDS)){
  const f=p.flags[e];need(exactKeys(f,FLAGS)&&FLAGS.every(k=>typeof f[k]==="boolean"),"EXPLICIT_FLAGS");
  need(!f.SULFI_P22_FILES_V2||(f.SULFI_P22_PACKAGE_MEDIA&&f.SULFI_P22_CATALOG_READ),"FILES_V2_DEPENDENCIES");
  need(!f.SULFI_P22_ADMIN_V1||f.SULFI_P22_ADMIN_READ,"ADMIN_V1_DEPENDENCIES");
  need(!f.SULFI_P22_ADMIN_IAM_WRITES||(e==="master"&&f.SULFI_P22_ADMIN_V1),"IAM_FLAGS");
  need(!f.SULFI_P22_CLIENT_EVENTS||f.SULFI_P22_EVENT_POLICY_APPROVED,"EVENT_APPROVAL");
  if(e==="client")need(!f.SULFI_P22_ADMIN_READ&&!f.SULFI_P22_ADMIN_V1&&!f.SULFI_P22_ADMIN_IAM_WRITES,"CLIENT_ADMIN_DISABLED");
 }
 need(typeof p.d1Evidence==="string"&&p.d1Evidence.length>=20&&p.d1Evidence.length<=500&&!/[\r\n]/.test(p.d1Evidence),"D1_EVIDENCE_REQUIRED");
 return p;
}

function validateBadging(b,edition,p){
 const line=b.split(/\r?\n/).find(x=>x.startsWith("package:"));
 need(!!line,"PACKAGE_LINE");
 const field=k=>line.match(new RegExp("(?:^|\\s)"+k+"='([^']*)'"))?.[1];
 need(field("name")===IDS[edition]&&field("versionCode")===String(p.versionCode)&&field("versionName")===p.versionName,"PACKAGE_VERSION");
 need(/^sdkVersion:'24'\s*$/m.test(b)&&/^targetSdkVersion:'36'\s*$/m.test(b),"SDK");
 need(!/^application-debuggable\b/m.test(b)&&!/^application-testOnly\b/m.test(b),"DEBUG_OR_TEST_ONLY");
}

function validateCert(out,code,signed){
 const certs=[...out.matchAll(/Signer #\d+ certificate SHA-256 digest: ([0-9a-f]+)/g)].map(x=>x[1]);
 if(signed)need(code===0&&certs.length===1&&certs[0]===CERT,"CERTIFICATE_MISMATCH");
 else need(code!==0&&certs.length===0,"EXPECTED_UNSIGNED");
}

function selftest(){
 let count=0;const throws=(f,msg)=>{let hit=false;try{f();}catch(e){hit=e.message===msg;}need(hit,"TEST_EXPECTED_"+msg);count++;};
 const clone=x=>JSON.parse(JSON.stringify(x));
 const f=Object.fromEntries(FLAGS.map(k=>[k,false]));
 const p={sourceSHA:"a".repeat(40),versionCode:30,versionName:"0.4.22",legacyApi:"https://script.google.com/macros/s/test/exec",googleWebClientId:"1234-test.apps.googleusercontent.com",p22Host:P22,flags:{master:{...f},client:{...f}},d1Evidence:"Reviewed synthetic D1 receipt"};
 validatePlan(p);count++;
 for(const [mut,msg] of [[x=>x.versionCode=29,"VERSION_CODE"],[x=>x.sourceSHA="main","SOURCE_SHA"],[x=>x.legacyApi="https://"+P22+"/_staging","LEGACY_ENDPOINT"],[x=>x.p22Host="example.org","P22_TARGET"],[x=>delete x.flags.client.SULFI_PROJECT22,"EXPLICIT_FLAGS"],[x=>x.flags.client.SULFI_P22_ADMIN_READ=true,"CLIENT_ADMIN_DISABLED"],[x=>x.flags.master.SULFI_P22_FILES_V2=true,"FILES_V2_DEPENDENCIES"],[x=>x.flags.master.SULFI_P22_CLIENT_EVENTS=true,"EVENT_APPROVAL"],[x=>x.d1Evidence="","D1_EVIDENCE_REQUIRED"],[x=>x.extra=true,"PLAN_FIELDS"]]){const v=clone(p);mut(v);throws(()=>validatePlan(v),msg);}
 const b="package: name='"+IDS.master+"' versionCode='30' versionName='0.4.22'\nsdkVersion:'24'\ntargetSdkVersion:'36'\n";
 validateBadging(b,"master",p);count++;
 throws(()=>validateBadging(b,"client",p),"PACKAGE_VERSION");
 throws(()=>validateBadging(b+"application-debuggable\n","master",p),"DEBUG_OR_TEST_ONLY");
 throws(()=>validateBadging(b.replace("sdkVersion:'24'","sdkVersion:'23'"),"master",p),"SDK");
 validateCert("Signer #1 certificate SHA-256 digest: "+CERT,0,true);count++;
 throws(()=>validateCert("Signer #1 certificate SHA-256 digest: "+"a".repeat(64),0,true),"CERTIFICATE_MISMATCH");
 throws(()=>validateCert("Signer #1 certificate SHA-256 digest: "+CERT+"\nSigner #2 certificate SHA-256 digest: "+CERT,0,true),"CERTIFICATE_MISMATCH");
 validateCert("",1,false);count++;
 throws(()=>validateCert("",0,false),"EXPECTED_UNSIGNED");
 return count;
}

const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const digest = file => hash(fs.readFileSync(file));
function publicEnv(){
 return Object.fromEntries(Object.entries(process.env).filter(([k])=>!KEYS.includes(k)&&!k.startsWith('SULFI_SIGNING_')&&!['GH_TOKEN','GITHUB_TOKEN','NRZ_TOKEN'].includes(k)));
}
function execute(cmd,args,{cwd,env=publicEnv(),quiet=false,binary=false}={}){
 const r=spawnSync(cmd,args,{cwd,env,encoding:binary?null:'utf8',maxBuffer:32*1024*1024,timeout:20*60*1000});
 need(!r.error && r.status===0,'COMMAND_FAILED_'+path.basename(cmd));
 if(!quiet&&!binary)process.stdout.write(r.stdout);
 return r.stdout;
}
function tools(){
 const dir=path.join(process.env.ANDROID_HOME||process.env.ANDROID_SDK_ROOT||'/invalid','build-tools','36.0.0');
 const t=Object.fromEntries(['aapt','apksigner','zipalign'].map(k=>[k,path.join(dir,k)]));
 need(Object.values(t).every(x=>fs.existsSync(x)),'PINNED_ANDROID_TOOLS_REQUIRED');
 return t;
}
function loadPlan(file,approved){
 need(/^[a-f0-9]{64}$/.test(approved||'')&&digest(file)===approved,'APPROVED_PLAN_HASH');
 return validatePlan(JSON.parse(fs.readFileSync(file,'utf8')));
}
function apk(file,edition,p,signed){
 const t=tools(), size=fs.statSync(file).size;
 need(size>0&&size<=512*1024*1024,'APK_SIZE');
 validateBadging(execute(t.aapt,['dump','badging',file],{quiet:true}),edition,p);
 const xml=execute(t.aapt,['dump','xmltree',file,'AndroidManifest.xml'],{quiet:true});
 need(!xml.split('\n').some(l=>/(?:debuggable|testOnly|usesCleartextTraffic)/.test(l)&&/(?:0xffffffff|=true)/.test(l)),'UNSAFE_MANIFEST_FLAG');
 const list=execute('unzip',['-Z1',file],{quiet:true}).trim().split('\n');
 need(new Set(list).size===list.length&&!list.some(n=>n.startsWith('/')||n.split('/').includes('..')||/\.(jks|keystore|p12)$|(?:^|\/)\.env(?:$|\.)/i.test(n)),'UNSAFE_ZIP_CONTENT');
 need(list.includes('lib/arm64-v8a/libapp.so')&&list.includes('lib/arm64-v8a/libflutter.so')&&!list.includes('assets/flutter_assets/kernel_blob.bin'),'RELEASE_AOT_REQUIRED');
 execute('unzip',['-tq',file],{quiet:true});
 // These are necessary binary markers, not proof of effective runtime behavior.
 const app=execute('unzip',['-p',file,'lib/arm64-v8a/libapp.so'],{quiet:true,binary:true});
 for(const value of [p.legacyApi,p.googleWebClientId,...(Object.values(p.flags[edition]).some(Boolean)?[p.p22Host]:[])])need(app.includes(Buffer.from(value)),'COMPILED_PUBLIC_CONFIG_MARKER_MISSING');
 const check=spawnSync(t.apksigner,['verify','--print-certs',file],{env:publicEnv(),encoding:'utf8',timeout:120000});
 need(!check.error&&Number.isInteger(check.status),'SIGNATURE_TOOL_FAILED');
 validateCert(check.stdout||'',check.status,signed);
 if(signed)execute(t.zipalign,['-c','-P','16','4',file],{quiet:true});
 return {edition,package:IDS[edition],versionCode:p.versionCode,versionName:p.versionName,minSdk:24,targetSdk:36,debuggable:false,signed,certificateSHA256:signed?CERT:null,sha256:digest(file),size,zipCRC:'PASS',compiledMarkers:'PASS'};
}
function noSecrets(){
 need(![...KEYS,'GH_TOKEN','GITHUB_TOKEN','NRZ_TOKEN'].some(k=>process.env[k])&&!Object.entries(process.env).some(([k,v])=>k.startsWith('SULFI_SIGNING_')&&v),'BUILD_MUST_NOT_HAVE_SIGNING_SECRETS_OR_SCOPED_TOKEN');
}
function sourceCheck(source,p){
 need(execute('git',['rev-parse','HEAD'],{cwd:source,quiet:true}).trim()===p.sourceSHA,'SOURCE_PIN_MISMATCH');
 need(execute('git',['status','--porcelain','--untracked-files=no'],{cwd:source,quiet:true}).trim()==='','TRACKED_SOURCE_DIRTY');
}
function save(file,obj){fs.writeFileSync(file,JSON.stringify(obj,null,2)+'\n',{mode:0o600,flag:'wx'});}
function outputDir(dir){fs.mkdirSync(dir,{mode:0o700});return fs.realpathSync(dir);}
function build(source,out,p,planHash){
 noSecrets();source=fs.realpathSync(source);sourceCheck(source,p);
 need(JSON.parse(execute('flutter',['--version','--machine'],{quiet:true})).frameworkRevision===FLUTTER,'FLUTTER_PIN');
 need(/release\s*\{[^}]*signingConfig\s*=\s*null/s.test(fs.readFileSync(path.join(source,'android/app/build.gradle.kts'),'utf8')),'UNSIGNED_RELEASE_CONFIG_REQUIRED');
 execute('flutter',['pub','get','--enforce-lockfile'],{cwd:source});sourceCheck(source,p);
 out=outputDir(out);const pair=[];
 for(const edition of Object.keys(IDS)){
  const args=['build','apk','--release','--no-pub','--build-name='+p.versionName,'--build-number='+p.versionCode,
   '--dart-define=SULFI_ALCHEMIST_API='+p.legacyApi,'--dart-define=SULFI_GOOGLE_WEB_CLIENT_ID='+p.googleWebClientId,
   '--dart-define=SULFI_EDITION='+edition,...FLAGS.map(k=>'--dart-define='+k+'='+p.flags[edition][k])];
  execute('flutter',args,{cwd:source});
  const file=path.join(out,edition+'-unsigned.apk');
  fs.copyFileSync(path.join(source,'build/app/outputs/flutter-apk/app-release.apk'),file,fs.constants.COPYFILE_EXCL);
  pair.push(apk(file,edition,p,false));
 }
 sourceCheck(source,p);
 save(path.join(out,'unsigned-manifest.json'),{sourceSHA:p.sourceSHA,planSHA256:planHash,pair,status:'UNSIGNED_ONLY',ownerInstall:false});
}
function checkPair(input,p,planHash,signed){
 const file=path.join(input,signed?'signed-manifest.json':'unsigned-manifest.json');
 const m=JSON.parse(fs.readFileSync(file,'utf8'));
 need(m.sourceSHA===p.sourceSHA&&m.planSHA256===planHash&&Array.isArray(m.pair)&&m.pair.length===2,'PAIR_PROVENANCE');
 const pair=Object.keys(IDS).map(e=>{
  const result=apk(path.join(input,e+(signed?'':'-unsigned')+'.apk'),e,p,signed);
  const old=m.pair.filter(x=>x.edition===e);
  need(old.length===1&&old[0].sha256===result.sha256&&old[0].size===result.size,'APK_BYTES_CHANGED');
  return result;
 });
 return pair;
}
function signingTrust(){
 const expected={GITHUB_REPOSITORY:REPO,GITHUB_REF:'refs/heads/main',GITHUB_REF_PROTECTED:'true',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_ACTOR:'luxhypnomaster',GITHUB_TRIGGERING_ACTOR:'luxhypnomaster',D2_SIGN_CONFIRMATION:'SIGN_OWNER_PAIR_NO_PUBLIC_DELIVERY'};
 need(Object.entries(expected).every(([k,v])=>process.env[k]===v),'OWNER_PROTECTED_MAIN_REQUIRED');
 need(process.env.D2_PRIVATE_HANDOFF_APPROVED==='OWNER_CONFIRMED_PRIVATE_HANDOFF','PRIVATE_HANDOFF_APPROVAL_REQUIRED');
 need(KEYS.every(k=>process.env[k]),'EXISTING_SIGNING_BINDINGS_REQUIRED');
}
function sign(input,out,p,planHash,approvedManifest){
 signingTrust();
 need(/^[a-f0-9]{64}$/.test(approvedManifest||'')&&digest(path.join(input,'unsigned-manifest.json'))===approvedManifest,'OWNER_APPROVED_UNSIGNED_MANIFEST_REQUIRED');
 checkPair(input,p,planHash,false);
 const t=tools(), tmp=fs.mkdtempSync(path.join(process.env.RUNNER_TEMP||os.tmpdir(),'.sulfi-d2-'));
 fs.chmodSync(tmp,0o700);
 const key=path.join(tmp,'existing.keystore');
 const encoded=process.env[KEYS[0]].replace(/\s/g,'');
 const store=Buffer.from(encoded,'base64');
 try{
  need(store.length>0&&store.length<=1024*1024&&store.toString('base64')===encoded,'KEYSTORE_ENCODING_OR_SIZE');
  fs.writeFileSync(key,store,{mode:0o600,flag:'wx'});store.fill(0);
  const env=Object.fromEntries(Object.entries({PATH:process.env.PATH,HOME:process.env.HOME,JAVA_HOME:process.env.JAVA_HOME,[KEYS[1]]:process.env[KEYS[1]],[KEYS[3]]:process.env[KEYS[3]]}).filter(([,v])=>typeof v==='string'));
  const cert=execute('keytool',['-exportcert','-keystore',key,'-alias',process.env[KEYS[2]],'-storepass:env',KEYS[1]],{env,quiet:true,binary:true});
  need(hash(cert)===CERT,'HISTORICAL_CERT_MISMATCH');
  out=outputDir(out);const pair=[];
  for(const edition of Object.keys(IDS)){
   const aligned=path.join(tmp,edition+'-aligned.apk'), dest=path.join(out,edition+'.apk');
   execute(t.zipalign,['-P','16','-f','4',path.join(input,edition+'-unsigned.apk'),aligned],{quiet:true});
   execute(t.apksigner,['sign','--ks',key,'--ks-key-alias',process.env[KEYS[2]],'--ks-pass','env:'+KEYS[1],'--key-pass','env:'+KEYS[3],'--v4-signing-enabled','false','--out',dest,aligned],{env,quiet:true});
   pair.push(apk(dest,edition,p,true));
  }
  save(path.join(out,'signed-manifest.json'),{sourceSHA:p.sourceSHA,planSHA256:planHash,unsignedManifestSHA256:approvedManifest,pair,status:'SIGNED_QUARANTINE',ownerInstall:false,physicalQA:'NOT_RUN',delivery:'NOT_AUTHORIZED'});
 }finally{store.fill(0);fs.rmSync(tmp,{recursive:true,force:true});}
}
function main(){
 const [cmd,plan,approved,a,b,c]=process.argv.slice(2);
 if(cmd==='selftest'){console.log('PASS '+selftest()+' controlled validation cases');return;}
 need(['build','verify-unsigned','sign','verify-signed'].includes(cmd),'COMMAND_REQUIRED');
 const p=loadPlan(plan,approved);
 if(cmd==='build')build(a,b,p,approved);
 else if(cmd==='sign')sign(a,b,p,approved,c);
 else {console.log(JSON.stringify(checkPair(a,p,approved,cmd==='verify-signed'),null,2));}
}
try{main();}catch(e){console.error(/^[A-Z0-9_-]+$/.test(e.message)?e.message:'D2_BLOCKED');process.exitCode=1;}
