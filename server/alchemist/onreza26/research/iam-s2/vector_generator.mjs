// Controlled vector generator. Run only in isolated CI. Private keys remain
// in process memory; output contains public keys, signatures and fake IDs.
import {generateKeyPairSync} from 'node:crypto';
import {createWire} from './wire.mjs';
import {sha256,signPacket,fingerprint} from './node_verifier.mjs';
const w=createWire(sha256,{version:2});
const H=w.digest;
export function generateVectors(){
 const keys=Object.fromEntries(['root','sender','callback','approval'].map(k=>[k,generateKeyPairSync('rsa',{modulusLength:2048,publicExponent:65537})]));
 const pub=k=>keys[k].publicKey.export({format:'pem',type:'spki'});
 const sign=(kind,v,k)=>signPacket(kind,v,keys[k].privateKey,w);
 const profile={version:1,purpose:'SYNTHETIC_ROUNDTRIP',environment:'synthetic-test',testId:'vector-test',repositoryId:'1234',installationId:'4321',workflowId:'5678',workflowRef:'example/test/.github/workflows/test.yml@refs/heads/test/s2',workflowSha:'b'.repeat(40),sourceSha:'c'.repeat(40),gitRef:'refs/heads/test/s2',jobRef:'controlled',gasTestRef:'gas-fixture',machineProfileRef:'machine-fixture',expiresAt:1100};
 const binding={scope:{serverId:'fixture-server',environment:'synthetic-i1'},targetRef:'fixture-target',releaseSha:'a'.repeat(40),profileRevision:1,policyRevision:2,profileDigest:H(profile),executor:{executorId:'fixture-executor',projectRef:'fixture-project',repositoryId:profile.repositoryId,workflowRef:'.github/workflows/test.yml',workflowSha:profile.workflowSha,sourceSha:profile.sourceSha,jobRef:profile.jobRef,ref:profile.gitRef}};
 const identity=k=>({keyId:k+'-key',keyVersion:1,publicKey:pub(k),fingerprint:fingerprint(pub(k)),status:'ACTIVE',notBefore:900,notAfter:1200,purpose:'SYNTHETIC_I1'});
 const credential=(k,messageTypes)=>({...identity(k),principal:k+'-fixture',issuer:k+'-issuer',audience:'fixture-receiver',messageTypes,binding});
 const registry={version:2,environment:'synthetic-i1',epoch:7,revisionRef:'rev-8',issuedAt:950,expiresAt:1100,state:'READY',pendingIntents:[],credentials:[credential('sender',['TEST_HELLO','TEST_STATUS']),credential('callback',['TEST_ACK','TEST_FINAL'])],authorizers:[identity('approval')]};
 const registryPacket=sign('REGISTRY',registry,'root');
 const checkpoint={state:'READY',environment:'synthetic-i1',epoch:7,revisionRef:'rev-8',registryDigest:H(registry),pendingIntents:[],observedAt:1000};
 const msg=(type,messageId,payload)=>({version:1,type,profileDigest:H(profile),testId:profile.testId,requestId:'request-1',nonce:'d'.repeat(64),messageId,payload});
 const hello=msg('TEST_HELLO','hello-1',{kind:'TEST_HELLO'});
 const receipt=(kind,message,revision,recordedAt)=>({kind,testId:message.testId,requestId:message.requestId,nonce:message.nonce,messageId:message.messageId,messageDigest:H(message),recordedAt,revision,providerMutation:false});
 const ackReceipt=receipt('TEST_ACK',hello,1,1000);
 const ack=msg('TEST_ACK','ack-1',{kind:'TEST_ACK',receipt:ackReceipt});
 const final=msg('TEST_FINAL','final-1',{kind:'TEST_FINAL',ackDigest:H(ackReceipt)});
 const status=msg('TEST_STATUS','status-1',{kind:'TEST_STATUS'});
 const empty={version:1,profileDigest:H(profile),testId:profile.testId,revision:0,lastAt:0,exchange:null};
 const after={...empty,revision:1,lastAt:1000,exchange:{requestId:hello.requestId,nonce:hello.nonce,hello:{messageId:hello.messageId,messageDigest:H(hello)},ack:ackReceipt,final:null}};
 const completed={...after,revision:2,lastAt:1001,exchange:{...after.exchange,final:receipt('TEST_FINAL',final,2,1001)}};
 const transition=(old,next)=>({namespace:'fixture-namespace',expectedAnchor:{namespace:'fixture-namespace',revision:old.revision,stateDigest:H(old),anchorRef:'anchor-'+old.revision},nextRevision:next.revision,nextDigest:H(next)});
 function packet(m,k,name,t=null,r=registry,rp=registryPacket,cp=checkpoint){
  const e={version:2,messageType:m.type,purpose:'SYNTHETIC_I1',issuer:k+'-issuer',audience:'fixture-receiver',principal:k+'-fixture',keyId:k+'-key',keyVersion:1,environment:'synthetic-i1',issuedAt:990,expiresAt:1050,messageId:m.messageId,payloadDigest:H(m),requestId:m.requestId,operationId:'operation-1',intentFingerprint:'e'.repeat(64),binding,authorityEpoch:r.epoch,authorityRevisionRef:r.revisionRef,coordinatorEpoch:2,localFence:3,receiverFence:['TEST_HELLO','TEST_STATUS'].includes(m.type)?null:4};
  const p={version:2,decision:'ALLOW',permitId:'permit-'+name,approvalRef:'approval-fixture',keyId:'approval-key',keyVersion:1,environment:'synthetic-i1',purpose:'SYNTHETIC_I1',audience:e.audience,envelopeDigest:H(e),authorityEpoch:r.epoch,authorityRevisionRef:r.revisionRef,registryDigest:H(r),issuedAt:991,expiresAt:1040,action:t?'TRANSITION':'MESSAGE',transitionDigest:t?H(t):null};
  return {envelopePacket:sign('ENVELOPE',e,k),payload:m,permitPacket:sign('PERMIT',p,'approval')};
 }
 const packets={hello:packet(hello,'sender','hello'),ack:packet(ack,'callback','ack'),final:packet(final,'callback','final'),status:packet(status,'sender','status'),helloTransition:packet(hello,'sender','hello-transition',transition(empty,after)),finalTransition:packet(final,'callback','final-transition',transition(after,completed)),deniedStatusTransition:packet(status,'sender','denied-status-transition',transition(empty,after))};
 // A freshly signed revoked registry + valid machine/permit signatures MUST fail
 // despite current checkpoint. Old signed registry must fail against new anchor.
 const revoked=structuredClone(registry);revoked.revisionRef='rev-9';revoked.credentials[0].status='REVOKED';
 const revokedRegistry=sign('REGISTRY',revoked,'root');
 const revokedCheckpoint={...checkpoint,revisionRef:revoked.revisionRef,registryDigest:H(revoked)};
 const negative={revokedRegistry,revokedCheckpoint,revokedPacket:packet(hello,'sender','revoked',null,revoked)};
 return {version:2,fixtureClock:1000,registryRootPem:pub('root'),profile,registryPacket,checkpoint,packets,negative,transitions:{hello:transition(empty,after),final:transition(after,completed)},expected:{empty,after,completed,profileDigest:H(profile),ackDigest:H(ackReceipt)}};
}
