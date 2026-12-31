// Isolated P22 delivery candidate: binds to the existing protected,
// target-scoped configuration/custody ports, never to the OAuth vault.
// No live provider calls are made here. Caller must hold the P22 writer lease.
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';

export const ALPN = 'alchemic/https/1';
const fail = code => { throw new Error(code); };
const check = (v, code) => { if (!v) fail(code); };
const validId = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
function decode(raw) {
  check(typeof raw === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(raw), 'IROH_SECRET_INVALID');
  const bytes = Buffer.from(raw, 'base64');
  check(bytes.length === 32 && bytes.toString('base64') === raw, 'IROH_SECRET_INVALID');
  return bytes;
}

// Exact Iroh library derivation, no secret in arguments or stdout.
export function deriveWithGateway(binary, seed) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, ['--derive-endpoint-id'], { stdio: ['pipe', 'pipe', 'ignore'], env: {} });
    let out = '', done = false;
    const finish = (err, id) => {
      if (done) return; done = true; clearTimeout(timer);
      err ? reject(new Error('IROH_DERIVE_FAILED')) : resolve(id);
    };
    const timer = setTimeout(() => { child.kill(); finish(true); }, 5000);
    child.on('error', () => finish(true));
    child.stdin.on('error', () => finish(true));
    child.stdout.on('data', chunk => {
      out += chunk.toString('utf8');
      if (out.length > 256) { child.kill(); finish(true); }
    });
    child.on('close', code => finish(code !== 0 || !validId(out.trim()), out.trim()));
    child.stdin.end(seed);
  });
}

function config(pin) {
  check(validId(pin?.endpointId), 'IROH_PIN_REQUIRED');
  check(/^[a-z][a-z0-9-]{0,40}$/.test(pin.environment), 'IROH_ENVIRONMENT_INVALID');
  let url;
  try { url = new URL(pin.origin); } catch { fail('IROH_ORIGIN_INVALID'); }
  check(url.protocol === 'https:' && url.origin === pin.origin && !url.username && !url.password, 'IROH_ORIGIN_INVALID');
  check(Number.isSafeInteger(pin.generation) && pin.generation > 0, 'IROH_GENERATION_INVALID');
  check(Number.isSafeInteger(pin.validUntil) && pin.validUntil > 0, 'IROH_EXPIRY_INVALID');
  // No arbitrary relay URLs or secrets are accepted in this draft contract.
  return Object.freeze({version:1, endpointId:pin.endpointId, environment:pin.environment,
    origin:pin.origin, alpn:ALPN, generation:pin.generation, validUntil:pin.validUntil,
    revocationPolicy:'SIGNED_APK_REPLACEMENT', discovery:{mode:'IROH_N0_DEFAULT'}});
}

function assertScope(pin, scope) {
  check(pin?.environment === scope.environment && pin.origin === scope.origin, 'IROH_SCOPE_MISMATCH');
}

// Port contract:
// inspect(scope) -> { virgin: boolean, secret: base64|null, pin: object|null, independentCustodyVerified: boolean }
// installFirstAtomically(scope, secret, pin) -> exact atomic create-if-virgin;
// independent custody must be durable and verified as part of the receipt.
// restoreAuthorized(scope, pin) -> {secret, authorized, independentCustodyVerified, endpointId};
// restoreMissingAtomically(scope, secret, pin) -> CAS missing secret, unchanged pin.
// No implicit permission, no automatic overwrite or recovery from corruption.
export async function provisionIdentity({mode,scope,first,port,derive,clock=Date.now}) {
  check(['FIRST_INSTALL','UPDATE','RESTART','ROLLBACK','EXISTING_AUTHORIZED_RECOVERY'].includes(mode), 'IROH_MODE_INVALID');
  let current = await port.inspect(scope);
  let installedPin = null;
  if (mode === 'FIRST_INSTALL' && current?.virgin === true) {
    check(current.secret === null && current.pin === null && first?.authorized === true, 'IROH_FIRST_INSTALL_DENIED');
    const seed = randomBytes(32);
    try {
      const pin = {endpointId:await derive(seed), environment:scope.environment, origin:scope.origin,
        generation:1, validUntil:first.validUntil};
      config(pin);
      check(pin.validUntil > clock(), 'IROH_EXPIRED');
      const receipt = await port.installFirstAtomically(scope, seed.toString('base64'), pin);
      check(receipt?.committed === true && receipt.independentCustodyVerified === true, 'IROH_INSTALL_UNCERTAIN');
      installedPin = config(pin);
    } finally { seed.fill(0); }
    current = await port.inspect(scope);
  }
  check(current?.virgin === false && current.pin, 'IROH_EXISTING_IDENTITY_REQUIRED');
  check(current.independentCustodyVerified === true, 'IROH_CUSTODY_UNVERIFIED');
  assertScope(current.pin, scope);
  const artifact = config(current.pin);
  if (installedPin) check(JSON.stringify(artifact) === JSON.stringify(installedPin), 'IROH_INSTALL_PIN_CHANGED');
  check(artifact.validUntil > clock(), 'IROH_EXPIRED');
  if (mode === 'EXISTING_AUTHORIZED_RECOVERY' && current.secret === null) {
    const recovery = await port.restoreAuthorized(scope, current.pin);
    check(recovery?.authorized === true && recovery.independentCustodyVerified === true && recovery.endpointId === artifact.endpointId, 'IROH_RECOVERY_UNVERIFIED');
    const restored = recovery.secret;
    const bytes = decode(restored);
    try { check(await derive(bytes) === artifact.endpointId, 'IROH_RECOVERY_MISMATCH'); }
    finally { bytes.fill(0); }
    check(await port.restoreMissingAtomically(scope, restored, current.pin) === true, 'IROH_RESTORE_UNCERTAIN');
    current = await port.inspect(scope);
    check(current?.virgin === false && current.independentCustodyVerified === true, 'IROH_CUSTODY_UNVERIFIED');
    assertScope(current.pin, scope);
    check(JSON.stringify(config(current.pin)) === JSON.stringify(artifact), 'IROH_RESTORE_PIN_CHANGED');
  }
  const bytes = decode(current.secret);
  try { check(await derive(bytes) === artifact.endpointId, 'IROH_IDENTITY_MISMATCH'); }
  finally { bytes.fill(0); }
  return artifact;
}


// Runtime materialization from the existing protected ONREZA secret injection.
// It is intentionally not a new persistent store. A private per-process
// directory is used; update/rollback recover the same protected source value.
// Caller passes the authenticated scope and independently retained pin.
export async function prepareRuntimeIdentity({scope,pin,secret,derive,runtimeRoot,localOrigin,clock=Date.now}) {
  const {mkdtemp, chmod, writeFile, rm, lstat} = await import('node:fs/promises');
  const {join} = await import('node:path');
  assertScope(pin,scope);
  const artifact = config(pin);
  check(artifact.validUntil > clock(),'IROH_EXPIRED');
  check(typeof localOrigin==='string' && /^(127\.0\.0\.1|\[::1\]):[0-9]{1,5}$/.test(localOrigin),'IROH_LOCAL_ORIGIN_INVALID');
  const port=Number(localOrigin.split(':').at(-1));
  check(port>0 && port<=65535,'IROH_LOCAL_ORIGIN_INVALID');
  const root=await lstat(runtimeRoot);
  check(root.isDirectory() && !root.isSymbolicLink() && (root.mode&0o077)===0,'IROH_RUNTIME_ROOT_UNSAFE');
  const bytes=decode(secret);
  let dir;
  try {
    check(await derive(bytes)===artifact.endpointId,'IROH_IDENTITY_MISMATCH');
    dir=await mkdtemp(join(runtimeRoot,'iroh-'));
    await chmod(dir,0o700);
    const path=join(dir,'seed');
    await writeFile(path,bytes,{flag:'wx',mode:0o600});
    return Object.freeze({artifact,env:Object.freeze({
      ALCHEMIC_IROH_ENABLED:'1', ALCHEMIC_IROH_ORIGIN:localOrigin,
      ALCHEMIC_IROH_KEY_FILE:path, ALCHEMIC_IROH_EXPECTED_ENDPOINT_ID:artifact.endpointId
    }),dispose:async()=>rm(dir,{recursive:true,force:true})});
  } catch(e) {
    if(dir) await rm(dir,{recursive:true,force:true});
    throw e;
  } finally {bytes.fill(0);}
}
