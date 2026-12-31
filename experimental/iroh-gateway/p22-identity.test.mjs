import test from 'node:test';
import assert from 'node:assert/strict';
import { provisionIdentity, deriveWithGateway, prepareRuntimeIdentity } from './p22-identity.mjs';

const binary = './target/release/alchemic-iroh-gateway';
const derive = seed => deriveWithGateway(binary, seed);
const scope = {environment:'staging',origin:'https://synthetic.invalid'};
const first = {authorized:true,validUntil:2000000000000};
const clock = () => 1800000000000;
function fixture() {
  let record = {virgin:true,secret:null,pin:null};
  let recovery = null;
  let installs = 0;
  let restores = 0;
  const port = {
    inspect: async () => structuredClone(record),
    installFirstAtomically: async (_,secret,pin) => {
      assert.equal(record.virgin,true);
      assert.equal(record.secret,null);
      installs++;
      record = {virgin:false,secret,pin:structuredClone(pin),independentCustodyVerified:true};
      recovery = structuredClone(record);
      return {committed:true,independentCustodyVerified:true};
    },
    restoreAuthorized: async (_,pin) => {
      assert.deepEqual(pin,recovery.pin);
      return {secret:recovery.secret,authorized:true,independentCustodyVerified:recovery.independentCustodyVerified,endpointId:recovery.pin.endpointId};
    },
    restoreMissingAtomically: async (_,secret,pin) => {
      assert.equal(record.secret,null);
      assert.deepEqual(pin,record.pin);
      restores++;
      record.secret = secret;
      return true;
    }
  };
  return {port, run: (mode, extra={}) => provisionIdentity({mode,scope,first,port,derive,clock,...extra}),
    get:()=>structuredClone(record), patch:p=>Object.assign(record,p),
    recoveryPatch:p=>Object.assign(recovery,p), counts:()=>[installs,restores]};
}
test('first install, exact public artifact, repeat and update/rollback preserve ID', async () => {
  const f=fixture(); const a=await f.run('FIRST_INSTALL');
  assert.equal(a.endpointId, await derive(Buffer.from(f.get().secret,'base64')));
  assert.deepEqual(Object.keys(a).sort(), ['version','endpointId','environment','origin','alpn','generation','validUntil','revocationPolicy','discovery'].sort());
  assert.equal(a.environment,scope.environment); assert.equal(a.origin,scope.origin);
  assert.equal(a.alpn,'alchemic/https/1'); assert.equal(a.generation,1);
  assert.equal(JSON.stringify(a).includes(f.get().secret),false);
  for(const mode of ['FIRST_INSTALL','RESTART','UPDATE','ROLLBACK']) assert.deepEqual(await f.run(mode),a);
  assert.deepEqual(f.counts(),[1,0]);
});
test('existing installation without secret fails without regeneration; authorized synthetic restore preserves ID', async () => {
  const f=fixture(); const a=await f.run('FIRST_INSTALL'); f.patch({secret:null});
  for(const mode of ['UPDATE','RESTART','ROLLBACK','FIRST_INSTALL']) await assert.rejects(f.run(mode),/IROH_SECRET_INVALID/);
  assert.deepEqual(f.counts(),[1,0]); assert.equal(f.get().secret,null);
  assert.deepEqual(await f.run('EXISTING_AUTHORIZED_RECOVERY'),a);
  assert.deepEqual(f.counts(),[1,1]);
});
test('tampered or corrupt secret, wrong environment, expiry and corrupt recovery rejected', async () => {
  const f=fixture(); await f.run('FIRST_INSTALL');
  const original=f.get();
  f.patch({secret:Buffer.alloc(32,99).toString('base64')});
  await assert.rejects(f.run('UPDATE'),/IROH_IDENTITY_MISMATCH/);
  f.patch({secret:'bad'}); await assert.rejects(f.run('RESTART'),/IROH_SECRET_INVALID/);
  f.patch(original);
  await assert.rejects(f.run('UPDATE',{scope:{...scope,environment:'other'}}),/IROH_SCOPE_MISMATCH/);
  await assert.rejects(f.run('UPDATE',{clock:()=>first.validUntil}),/IROH_EXPIRED/);
  f.patch({secret:null}); f.recoveryPatch({secret:Buffer.alloc(32,77).toString('base64')});
  await assert.rejects(f.run('EXISTING_AUTHORIZED_RECOVERY'),/IROH_RECOVERY_MISMATCH/);
  assert.deepEqual(f.counts(),[1,0]);
});
test('never generate on ambiguous or unauthorized first install', async () => {
  const f=fixture(); await assert.rejects(f.run('FIRST_INSTALL',{first:{...first,authorized:false}}),/IROH_FIRST_INSTALL_DENIED/);
  await assert.rejects(f.run('UPDATE'),/IROH_EXISTING_IDENTITY_REQUIRED/);
  f.patch({virgin:false}); await assert.rejects(f.run('FIRST_INSTALL'),/IROH_EXISTING_IDENTITY_REQUIRED/);
  assert.deepEqual(f.counts(),[0,0]);
});
test('independent first installs receive independent keys', async () => {
  const a=await fixture().run('FIRST_INSTALL'), b=await fixture().run('FIRST_INSTALL');
  assert.notEqual(a.endpointId,b.endpointId);
});

test('protected materialization and real fail-closed serving process, no key regeneration', async () => {
  const {mkdtemp,readFile,stat,unlink,rm,writeFile}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const exec=promisify(execFile);
  const root=await mkdtemp(join(tmpdir(),'b02-test-'));
  try {
    const f=fixture(); const a=await f.run('FIRST_INSTALL');
    const material=()=>prepareRuntimeIdentity({scope,pin:f.get().pin,secret:f.get().secret,derive,runtimeRoot:root,localOrigin:'127.0.0.1:443',clock});
    const runtime=await material();
    assert.deepEqual(runtime.artifact,a);
    assert.equal((await stat(runtime.env.ALCHEMIC_IROH_KEY_FILE)).mode&0o777,0o600);
    assert.equal(await derive(await readFile(runtime.env.ALCHEMIC_IROH_KEY_FILE)),a.endpointId);
    assert.equal(JSON.stringify(runtime.env).includes(f.get().secret),false);
    const env={...process.env,...runtime.env};
    await unlink(runtime.env.ALCHEMIC_IROH_KEY_FILE);
    await assert.rejects(exec(binary,[],{env,timeout:5000}),e=>e.code===1 && /identity missing/.test(e.stderr));
    await assert.rejects(stat(runtime.env.ALCHEMIC_IROH_KEY_FILE),{code:'ENOENT'});
    await writeFile(runtime.env.ALCHEMIC_IROH_KEY_FILE,Buffer.alloc(32,33),{mode:0o600});
    await assert.rejects(exec(binary,[],{env,timeout:5000}),e=>e.code===1 && /identity mismatch/.test(e.stderr));
    await runtime.dispose();
    const restarted=await material();
    assert.equal(restarted.artifact.endpointId,a.endpointId);
    await restarted.dispose();
    await exec(binary,[],{env:{...env,ALCHEMIC_IROH_ENABLED:'0'},timeout:5000});
  } finally {await rm(root,{recursive:true,force:true});}
});

test('unverified independent custody cannot be silently accepted after ambiguous installation', async () => {
  const f=fixture(); await f.run('FIRST_INSTALL');
  f.patch({independentCustodyVerified:false});
  await assert.rejects(f.run('FIRST_INSTALL'),/IROH_CUSTODY_UNVERIFIED/);
  await assert.rejects(f.run('UPDATE'),/IROH_CUSTODY_UNVERIFIED/);
  assert.deepEqual(f.counts(),[1,0]);
  f.patch({independentCustodyVerified:true,secret:null});
  f.recoveryPatch({independentCustodyVerified:false});
  await assert.rejects(f.run('EXISTING_AUTHORIZED_RECOVERY'),/IROH_RECOVERY_UNVERIFIED/);
  assert.deepEqual(f.counts(),[1,0]);
});

test('B01 canonical endpoint ID and protected post-restore readback enforced', async () => {
  const malformed=fixture();
  await assert.rejects(malformed.run('FIRST_INSTALL',{derive:async()=> 'not-a-canonical-hex-id'}),/IROH_PIN_REQUIRED/);
  assert.deepEqual(malformed.counts(),[0,0]);
  const f=fixture(); await f.run('FIRST_INSTALL'); f.patch({secret:null});
  const restore=f.port.restoreMissingAtomically;
  f.port.restoreMissingAtomically=async (...args)=>{
    await restore(...args);
    f.patch({independentCustodyVerified:false});
    return true;
  };
  await assert.rejects(f.run('EXISTING_AUTHORIZED_RECOVERY'),/IROH_CUSTODY_UNVERIFIED/);
});
test('first-install readback must retain the exact generated public pin', async () => {
  const f=fixture();
  const install=f.port.installFirstAtomically;
  f.port.installFirstAtomically=async (...args)=>{
    const receipt=await install(...args);
    f.patch({pin:{...f.get().pin,generation:2}});
    return receipt;
  };
  await assert.rejects(f.run('FIRST_INSTALL'),/IROH_INSTALL_PIN_CHANGED/);
  assert.deepEqual(f.counts(),[1,0]);
});
