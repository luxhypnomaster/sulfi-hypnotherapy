import assert from 'node:assert/strict';
import test from 'node:test';
import {fixture} from './support.mjs';
import {StagingAdmin} from '../adapters/staging_admin.mjs';
import {PackageAdmission} from '../adapters/package_admission.mjs';
import {digest} from '../core/contracts.mjs';

test('authoritative installation control checks roles and makes old package unusable after unblock',async t=>{
 const f=await fixture();
 t.after(f.close);
 await f.repo.migrate({packageAdmission:true});
 const admin=new StagingAdmin(f.repo);
 const owner=f.claims(f.session);
 await assert.rejects(admin.overview(owner,{}),{code:'ADMIN_SCOPE_DENIED'});
 await f.owner();
 const target=await f.repo.restore(f.proof('synthetic-other'),'staging-user','login',{allowNew:true});
 await f.pool.query("UPDATE p22_stage26.authority SET role='AUTHOR' WHERE uid=$1",[target.uid]);
 const targetClaims=f.claims(target);
 const manifest={schemaVersion:1,files:[{
  contentId:'synthetic-track',revisionId:'rev-1',sha256:'c'.repeat(64),mime:'audio/wav',byteLength:44,
 }]};
 const packages=new PackageAdmission(f.repo);
 await packages.admit(targetClaims,{operationId:'send',direction:'upload',manifest,manifestHash:digest(manifest)});
 const lock={operationId:'lock',targetInstallationId:target.iid,blocked:true,expectedGeneration:0};
 await assert.rejects(admin.setInstallation(targetClaims,lock),{code:'ADMIN_SCOPE_DENIED'});
 const result=await admin.setInstallation(owner,lock);
 assert.equal(result.generation,1);
 assert.deepEqual(await admin.setInstallation(owner,lock),result);
 await assert.rejects(admin.setInstallation(owner,{...lock,blocked:false}),{code:'IDEMPOTENCY_CONFLICT'});
 assert.equal((await admin.overview(owner,{})).blockedInstallations,1);
 await assert.rejects(packages.lookup(targetClaims,{operationId:'send'}),{code:'SESSION_REVOKED'});
 await assert.rejects(admin.setInstallation(owner,{...lock,operationId:'stale',blocked:false}),{code:'INSTALLATION_GENERATION_CHANGED'});
 const unlock=await admin.setInstallation(owner,{...lock,operationId:'reopen',blocked:false,expectedGeneration:1});
 assert.equal(unlock.generation,2);
 const reauth=await f.repo.restore(f.proof('synthetic-other'),target.iid,'reauth',{allowNew:true});
 await assert.rejects(packages.lookup(f.claims(reauth),{operationId:'send'}),{code:'PACKAGE_REVOKED'});
 assert.equal((await admin.overview(owner,{})).blockedInstallations,0);
});

test('Drive quota is queried only after SQL authorization and discarded after role loss',async t=>{
 const f=await fixture();
 t.after(f.close);
 let called=0,mode='available';
 const bytes={usedBytes:'850',limitBytes:'1000'};
 const admin=new StagingAdmin(f.repo,{driveQuota:async()=>{
  called++;
  if (mode==='disabled') throw Error('provider details');
  if (mode==='revoked') await f.repo.revoke(f.session.sid);
  return bytes;
 }});
 const claims=f.claims(f.session);
 await assert.rejects(admin.overview(claims,{}),{code:'ADMIN_SCOPE_DENIED'});
 assert.equal(called,0);
 await f.owner();
 const current=await admin.overview(claims,{});
 assert.deepEqual(current.driveQuota,{...bytes,source:'google-drive',observedAt:current.observedAt});
 mode='disabled';
 assert.equal((await admin.overview(claims,{})).driveQuota,null);
 mode='revoked';
 await assert.rejects(admin.overview(claims,{}),{code:'SESSION_REVOKED'});
 assert.equal(called,3);
});
