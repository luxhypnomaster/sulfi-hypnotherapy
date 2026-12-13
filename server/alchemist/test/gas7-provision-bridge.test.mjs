import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {buildMvpOverlay,gas7ProvisionDiagnosticCode} from '../coordinator/build-dormant.mjs';

const sourceSha='a'.repeat(40);
const ownerSubject='fixture-owner',ownerEmail='owner@example.test';
const googleAudience='fixture-web.apps.googleusercontent.com',ciAudience='fixture-ci.apps.googleusercontent.com';
const documentId='1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4',parentId='0ABrLaZRM6rT6Uk9PVA';
const scriptId='1810esAOGDfsUf6EYdT9y7uY5_v0dzBmb5YSfwPZkxtZJsKw_ByEre0Vc';
const ownerPermissionId='fixture-owner-grant';
const plan={ownerUid:'fixture-uid',genesisOperationId:'fixture-genesis',verificationRef:'fixture-proof',
  profile:{mode:'MVP_OWNER_ONLY',googleAudience,targetRef:'fixture-target',authority:{
    documentId,parentId,ownerPermissionId,readerPermissionId:null,scope:'fixture-scope',epoch:'fixture-epoch',ownerSubject
  }},providerRead:null,providerWrite:null};
const raw='{"version":1,"state":"UNINITIALIZED"}\n';
const secretMarker='private provider payload fixture';
const hash=s=>createHash('sha256').update(s).digest('hex');
const overlay=buildMvpOverlay(sourceSha);

function inspect({authorized=true,docsStatus=200,driveError=false,storeError=false,busy=false,
  activeScript=scriptId,matchingDigest=true,includeFloor=false}={}){
  const reads={store:0,drive:0,docs:0,writes:0,unlocks:0};
  const logs=[];
  const ctx=vm.createContext({
    AlchemistInitialConfig:{fullSourceVerified:true,ownerSubject,ownerEmail,ciAudience,
      androidWebAudience:googleAudience,projectFolderId:'fixture-folder',sourceSha,
      gas7ProvisioningDigest:matchingDigest?hash(JSON.stringify(plan)):'b'.repeat(64)},
    AlchemistJwt:{verify:(credential,options)=>{
      assert.equal(credential,'fixture-token');
      assert.equal(options.audience,ciAudience);
      assert.equal(options.ownerSubject,ownerSubject);
      return {email:ownerEmail,roles:authorized?['owner']:[]};
    }},
    AlchemistRateLimit:{checkIngress(){}},
    PropertiesService:{getScriptProperties(){
      reads.store++;
      if(storeError)throw Error(secretMarker);
      return {getProperty:key=>includeFloor&&key==='gas7.iam.authority.floor.v1'?'{}':null,
        setProperty(){reads.writes++;throw Error('unexpected write');}};
    }},
    LockService:{getScriptLock:()=>({tryLock:()=>!busy,releaseLock(){reads.unlocks++;}})},
    ScriptApp:{getScriptId:()=>activeScript,getOAuthToken:()=>secretMarker},
    Drive:{Files:{get(){
      reads.drive++;
      if(driveError)throw Error(secretMarker);
      return {id:documentId,mimeType:'application/vnd.google-apps.document',trashed:false,ownedByMe:true,
        capabilities:{canEdit:true},parents:[parentId],owners:[{permissionId:ownerPermissionId}]};
    }},Permissions:{list:()=>({permissions:[{id:ownerPermissionId,type:'user',role:'owner'}]})}},
    UrlFetchApp:{fetch(url,options){
      reads.docs++;
      assert.equal(url,'https://docs.googleapis.com/v1/documents/'+documentId);
      assert.equal(options.method,'get');
      return {getResponseCode:()=>docsStatus,getContentText:()=>docsStatus===200?JSON.stringify({
        documentId,revisionId:'fixture-revision',body:{content:[{startIndex:1,endIndex:raw.length+1,
          paragraph:{elements:[{textRun:{content:raw}}]}}]}
      }):secretMarker};
    }},
    Utilities:{getUuid:()=>'fixture-request',DigestAlgorithm:{SHA_256:'sha256'},Charset:{UTF_8:'utf8'},
      computeDigest:(_algorithm,text)=>Array.from(Buffer.from(hash(text),'hex'))},
    ContentService:{MimeType:{JSON:'json'},createTextOutput(text){return {setMimeType(){return text;}};}},
    console:{warn:message=>logs.push(message)}
  });
  for(const name of ['Catalog','Bootstrap','Router']){
    vm.runInContext(readFileSync(new URL('../src/'+name+'.js',import.meta.url),'utf8'),ctx);
  }
  for(const file of overlay.files)vm.runInContext(file.source,ctx);
  const contents=JSON.stringify({version:1,operation:'system.initialize',credential:'fixture-token',
    parameters:{phase:'inspect',plan}});
  const result=JSON.parse(ctx.doPost({postData:{type:'application/json',contents}}));
  assert.equal(reads.writes,0);
  assert.doesNotMatch(JSON.stringify({result,logs}),/private provider payload fixture|fixture-token/);
  return {result,reads,logs};
}

test('assembled GAS bridge returns bounded Docs status through the router and installer classifier',()=>{
  for(const status of [403,404,429,503]){
    const {result,reads,logs}=inspect({docsStatus:status});
    const code='AUTHORITY_HTTP_'+status;
    assert.equal(result.status,503);
    assert.equal(result.error.code,code);
    assert.equal(gas7ProvisionDiagnosticCode(result.error.code),code);
    assert.equal(JSON.parse(logs[0]).code,code);
    assert.equal(reads.unlocks,1);
  }
  assert.equal(inspect({docsStatus:'403\n'+secretMarker}).result.error.code,'GAS7_PROVISION_REGISTRY_NATIVE');
  for(const code of ['AUTHORITY_HTTP_399','AUTHORITY_HTTP_403\n','AUTHORITY_HTTP_600',secretMarker]){
    assert.equal(gas7ProvisionDiagnosticCode(code),null);
  }
});

test('assembled GAS bridge emits only fixed labels for native failures and lock contention',()=>{
  for(const [options,code] of [[{driveError:true},'GAS7_PROVISION_REGISTRY_NATIVE'],
    [{storeError:true},'GAS7_PROVISION_STORE_NATIVE'],[{busy:true},'GAS7_PROVISION_STORE_BUSY']]){
    const {result,logs}=inspect(options);
    assert.equal(result.error.code,code);
    assert.equal(JSON.parse(logs[0]).code,code);
  }
});

test('assembled GAS bridge retains OWNER, target, digest and floor gates and a read-only virgin inspect',()=>{
  const denied=inspect({authorized:false,driveError:true,storeError:true});
  assert.equal(denied.result.status,403);
  assert.equal(denied.result.error.code,'OWNER_REQUIRED');
  assert.deepEqual(denied.reads,{store:0,drive:0,docs:0,writes:0,unlocks:0});
  for(const [options,code] of [[{activeScript:'wrong-target'},'GAS7_PROVISION_TARGET_DENIED'],
    [{matchingDigest:false},'GAS7_PROVISION_PLAN_DENIED']]){
    const {result,reads}=inspect(options);
    assert.equal(result.error.code,code);
    assert.equal(reads.drive,0);
  }
  assert.equal(inspect({includeFloor:true}).result.error.code,'AUTHORITY_HEAD_MISMATCH');
  const {result,reads}=inspect();
  assert.equal(result.ok,true);
  assert.equal(result.result.state,'INSPECTED');
  assert.equal(result.result.registryState,'UNINITIALIZED');
  assert.equal(result.result.complete,false);
  assert.equal(reads.unlocks,1);
});
