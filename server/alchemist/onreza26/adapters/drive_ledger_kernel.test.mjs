import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createLedgerKernel} from './drive_ledger_kernel.mjs';
import {createLedgerCodec} from './drive_ledger_codec.mjs';
import archive from '../../experimental/backup22.cjs';
import {randomBytes} from 'node:crypto';
async function controlledScenarios(core,check) {
  const bytes=s=>Uint8Array.from([...s].map(c=>c.charCodeAt(0)));
  const str=b=>String.fromCharCode(...b);
  // Deterministic non-cryptographic codec for controlled state-machine tests ONLY.
  const codec={hash(b){let x=2166136261;for(const c of b)x=Math.imul(x^c,16777619)>>>0;return x.toString(16).padStart(8,"0").repeat(8);},seal:n=>bytes(JSON.stringify(n)),open:b=>JSON.parse(str(b))};
  const blank=()=>({version:1,records:{},blobs:{},events:[],commands:{},pins:{},dirty:{},historyKnown:false});
  const scope={serverId:"p22",environment:"staging",epoch:"epoch1"};
  const fixture=()=>{
    let count=0;const map=new Map();
    const g={formatVersion:1,...scope,sequence:0,ownId:"g",previousId:null,previousCipherHash:null,nextId:"n0",writerFence:0,operationId:null,phase:"GENESIS",claim:null,state:blank(),stages:{}};
    const gb=codec.seal(g);map.set("g",gb);
    let a={...scope,id:"g",sequence:0,sha256:codec.hash(gb)};
    const flags={};
    const objects={
      reserve:async()=>"id"+(++count),
      inspect:async(id)=>{if(flags.denied)throw Object.assign(Error("DENIED"),{code:"DENIED"});const b=map.get(id);return b?{id,bytes:b.slice(),sha256:codec.hash(b),privateVerified:true}:null;},
      createOnly:async(id,b)=>{if(flags.noWrite)throw Error("NETWORK");if(map.has(id))throw Error("CONFLICT");map.set(id,b.slice());if(flags.lostCreate)throw Error("LOST_REPLY");},
    };
    const checkpoint={read:async()=>a&&JSON.parse(JSON.stringify(a)),advance:async(_scope,old,next)=>{if(flags.noAdvance)return false;if(JSON.stringify(a)!==JSON.stringify(old))return false;a=JSON.parse(JSON.stringify(next));if(flags.lostAnchor)throw Error("LOST_ACK");return true;}};
    const config={scope,genesis:{id:"g",sha256:codec.hash(gb)},objects,checkpoint,codec,verifyRecovery:async(proof,context)=>flags.authorized===true&&proof==="fixture-only"&&context.environment==="staging"};
    return {ledger:core(config),restart:()=>core(config),map,flags,head:()=>a,setAnchor:v=>{a=v;}};
  };
  const error=async(fn,code)=>{let actual;try{await fn();}catch(e){actual=e.code??e.message;}check(actual===code,`expected ${code}, got ${actual}`);};
  let count=0;
  const test=async(fn)=>{await fn();count++;};
  await test(async()=>{const f=fixture();check(await f.ledger.readOnly(s=>s.version)===1);check(f.map.size===1);});
  await test(async()=>{const f=fixture();await f.ledger.run(async(s,save)=>{s.historyKnown=true;await save();},{operationId:"op1"});check(f.head().sequence===3);check(await f.restart().readOnly(s=>s.historyKnown));});
  await test(async()=>{const f=fixture();f.flags.lostCreate=true;f.flags.lostAnchor=true;await f.ledger.run(async()=>true,{operationId:"op1"});check(f.head().sequence===2);});
  await test(async()=>{const f=fixture();f.flags.noWrite=true;await error(()=>f.ledger.run(async()=>{}, {operationId:"op1"}),"LEDGER_WRITE_UNKNOWN");check(f.head().sequence===0);});
  await test(async()=>{const f=fixture();f.flags.noAdvance=true;await error(()=>f.ledger.run(async()=>{}, {operationId:"op1"}),"LEDGER_CHECKPOINT_UNKNOWN_OR_CONFLICT");await error(()=>f.restart().readOnly(()=>{}),"LEDGER_UNANCHORED_SUCCESSOR");});
  await test(async()=>{const f=fixture();f.map.delete("g");await error(()=>f.ledger.readOnly(()=>{}),"LEDGER_ANCHOR_MISSING_OR_CHANGED");});
  await test(async()=>{const f=fixture();f.setAnchor(null);await error(()=>f.ledger.run(async()=>{}, {operationId:"op1"}),"LEDGER_CHECKPOINT_REQUIRED");});
  await test(async()=>{const f=fixture();f.flags.denied=true;await error(()=>f.ledger.readOnly(()=>{}),"DENIED");});
  await test(async()=>{const f=fixture();await error(()=>f.ledger.run(async()=>{throw Error("CRASH");},{operationId:"op1"}),"CRASH");await error(()=>f.restart().run(async()=>{}, {operationId:"op2"}),"BACKUP_BUSY");check(await f.ledger.readOnly((_,m)=>m.claimed));});
  await test(async()=>{const f=fixture();let enter,release;const entered=new Promise(r=>enter=r),hold=new Promise(r=>release=r);const first=f.ledger.run(async()=>{enter();await hold;},{operationId:"op1"});await entered;await error(()=>f.restart().run(async()=>{}, {operationId:"op2"}),"BACKUP_BUSY");release();await first;});
  await test(async()=>{const f=fixture(),slot="a".repeat(64),b=bytes("sealed-archive");await f.ledger.run(async(s,save,stage)=>{await stage.write(slot,b);s.pendingUploads={[slot]:{id:"final1",sha256:codec.hash(b),bytes:b.length}};await save();check(str(await stage.read(slot))==="sealed-archive");s.objects={[slot]:{id:"final1",sha256:codec.hash(b),bytes:b.length,manifestHash:slot,integrityVerified:true}};delete s.pendingUploads[slot];await save();await stage.discard(slot);},{operationId:"op1"});check(f.head().sequence===4);check([...f.map.values()].some(v=>str(v)==="sealed-archive"));check(await f.restart().readOnly(s=>s.objects[slot].id)==="final1");});
  await test(async()=>{const f=fixture(),slot="a".repeat(64),b=bytes("sealed");await error(()=>f.ledger.run(async(s,save,stage)=>{await stage.write(slot,b);s.pendingUploads={[slot]:{id:"final1",sha256:"f".repeat(64),bytes:b.length}};await save();},{operationId:"op1"}),"LEDGER_PENDING_STAGE_MISMATCH");});
  await test(async()=>{const f=fixture(),slot="a".repeat(64),b=bytes("sealed");await error(()=>f.ledger.run(async(s,save,stage)=>{await stage.write(slot,b);await stage.discard(slot);},{operationId:"op1"}),"LEDGER_STAGE_STILL_REQUIRED");});
  await test(async()=>{const f=fixture();await error(()=>f.ledger.run(async(s)=>{s.historyKnown=true;},{operationId:"op1"}),"LEDGER_UNSAVED_OR_FAILED");});
  await test(async()=>{const f=fixture();const old=f.head();await f.ledger.run(async()=>{}, {operationId:"op1"});f.setAnchor(old);await error(()=>f.restart().readOnly(()=>{}),"LEDGER_UNANCHORED_SUCCESSOR");});
  await test(async()=>{const f=fixture();const results=await Promise.allSettled([f.ledger.run(async()=>{}, {operationId:"a"}),f.restart().run(async()=>{}, {operationId:"b"})]);check(results.filter(r=>r.status==="fulfilled").length===1,"exactly one claimant succeeds");});

  await test(async()=>{const f=fixture();f.flags.noAdvance=true;await error(()=>f.ledger.run(async()=>{}, {operationId:"op1"}),"LEDGER_CHECKPOINT_UNKNOWN_OR_CONFLICT");const recovery=await f.restart().inspectRecovery();check(recovery.successor.phase==="CLAIM");f.flags.noAdvance=false;await error(()=>f.restart().reconcile({expected:recovery.anchor,successor:recovery.successor.ref,proof:"fixture-only"}),"LEDGER_RECOVERY_AUTH_REQUIRED");f.flags.authorized=true;const res=await f.restart().reconcile({expected:recovery.anchor,successor:recovery.successor.ref,proof:"fixture-only"});check(res.claimed);await error(()=>f.restart().run(async()=>{}, {operationId:"op2"}),"BACKUP_BUSY");});
  await test(async()=>{const f=fixture();await error(()=>f.ledger.run(async()=>{throw Error("CRASH");},{operationId:"op1"}),"CRASH");const r=await f.restart().inspectRecovery();await error(()=>f.restart().releaseInterrupted({expected:r.anchor,operationId:"op1",proof:"fixture-only"}),"LEDGER_RECOVERY_AUTH_REQUIRED");f.flags.authorized=true;await error(()=>f.restart().releaseInterrupted({expected:r.anchor,operationId:"other",proof:"fixture-only"}),"LEDGER_RECOVERY_ANCHOR_CHANGED");const release=await f.restart().releaseInterrupted({expected:r.anchor,operationId:"op1",proof:"fixture-only"});check(release.status==="RELEASED");await f.restart().run(async()=>true,{operationId:"op2"});});
  await test(async()=>{const f=fixture(),slot="b".repeat(64),b=bytes("retained-ciphertext");await error(()=>f.ledger.run(async(s,save,stage)=>{await stage.write(slot,b);s.pendingUploads={[slot]:{id:"final2",sha256:codec.hash(b),bytes:b.length}};await save();throw Error("CRASH");},{operationId:"op1"}),"CRASH");const r=await f.restart().inspectRecovery();f.flags.authorized=true;await f.restart().releaseInterrupted({expected:r.anchor,operationId:"op1",proof:"fixture-only"});await f.restart().run(async(s,save,stage)=>{check(str(await stage.read(slot))==="retained-ciphertext");check(s.pendingUploads[slot].id==="final2");},{operationId:"op2"});});
  await test(async()=>{const f=fixture(),slot="c".repeat(64),b=bytes("sealed");await error(()=>f.ledger.run(async(s,save,stage)=>{await stage.write(slot,b);s.objects={[slot]:{id:"final3",sha256:codec.hash(b),bytes:b.length,manifestHash:slot,integrityVerified:false}};await save();},{operationId:"op1"}),"LEDGER_STAGE_RECEIPT_MISMATCH");});
  await test(async()=>{const f=fixture();let enter,release;const entered=new Promise(r=>enter=r),hold=new Promise(r=>release=r);const old=f.ledger.run(async(s,save)=>{enter();await hold;s.historyKnown=true;await save();},{operationId:"op1"});await entered;const r=await f.restart().inspectRecovery();f.flags.authorized=true;await f.restart().releaseInterrupted({expected:r.anchor,operationId:"op1",proof:"fixture-only"});release();await error(()=>old,"LEDGER_STALE_WRITER");check(await f.restart().readOnly(s=>s.historyKnown)===false);});
  await test(async()=>{const f=fixture();f.flags.noAdvance=true;await error(()=>f.ledger.run(async()=>{}, {operationId:"op1"}),"LEDGER_CHECKPOINT_UNKNOWN_OR_CONFLICT");const r=await f.restart().inspectRecovery();f.flags.authorized=true;f.flags.noAdvance=false;await error(()=>f.restart().reconcile({expected:r.anchor,successor:{...r.successor.ref,sha256:"f".repeat(64)},proof:"fixture-only"}),"LEDGER_RECOVERY_SUCCESSOR_CHANGED");});
  return count;
}
test('controlled DriveLedger state machine',async()=>assert.equal(await controlledScenarios(createLedgerKernel,assert.ok),22));
test('existing authenticated archive codec roundtrip and tamper rejection',()=>{
 const codec=createLedgerCodec(Buffer.alloc(32,1)),node={formatVersion:1,serverId:'p22',environment:'staging',epoch:'e1',state:{version:1}};
 const b=codec.seal(node);
 assert.deepEqual(codec.open(b),node);
 assert.match(codec.hash(b),/^[a-f0-9]{64}$/);
 const changed=Buffer.from(b);changed[changed.length-1]^=1;
 assert.throws(()=>codec.open(changed));
 assert.throws(()=>createLedgerCodec(Buffer.alloc(32,2)).open(b));
 assert.throws(()=>createLedgerCodec(Buffer.alloc(16)));
});
test('real existing backup receipt matches exact staged ciphertext and manifest',async()=>{
 const key=randomBytes(32),codec=createLedgerCodec(randomBytes(32));
 const bundle=archive.pack(Object.fromEntries(archive.groups.map(k=>[k,null])),[{path:'fixture',bytes:Buffer.from('synthetic')}]);
 const sealedBytes=archive.encrypt(bundle,key),objects=new Map();
 const destination={privateVerified:true,put:async(b,o)=>{objects.set(o.objectId,Buffer.from(b));return {id:o.objectId};},read:async r=>objects.get(r.id)};
 const result=await archive.verifiedPrivateBackup(bundle,key,destination,{sealedBytes,objectId:'final1'});
 assert.equal(result.id,'final1');assert.equal(result.manifestHash,bundle.manifestHash);assert.equal(result.sha256,codec.hash(sealedBytes));assert.equal(result.bytes,sealedBytes.length);assert.equal(result.integrityVerified,true);
 assert.deepEqual(objects.get('final1'),sealedBytes);
});
