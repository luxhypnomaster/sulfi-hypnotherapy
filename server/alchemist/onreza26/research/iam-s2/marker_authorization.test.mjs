import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {MachineVerifier,wire,fingerprint,signPacket,sha256} from './node_verifier.mjs';
import {createWire} from './wire.mjs';
import {signingInput} from './authority_evidence.mjs';
import {verifyMarkerAuthorization} from './marker_authorization.mjs';
const D=wire.digest,w=createWire(sha256,{version:2});
const f=JSON.parse(readFileSync(new URL('./golden-v2.json',import.meta.url),'utf8'));
const gen=()=>generateKeyPairSync('rsa',{modulusLength:2048,publicExponent:65537});
const keys=Object.fromEntries(['root','machine','approval','observer','closure'].map(k=>[k,gen()]));
const pem=k=>keys[k].publicKey.export({format:'pem',type:'spki'});
const signed=(kind,value,k)=>({value,signature:sign('RSA-SHA256',Buffer.from(signingInput(kind,value)),keys[k].privateKey).toString('base64url')});
function fixture(){
 const profile=structuredClone(f.profile),r=structuredClone(f.registryPacket.value),p=structuredClone(f.packets.final),e=p.envelopePacket.value;
 const machine=r.credentials.find(k=>k.principal===e.principal);
 r.credentials=[{...machine,publicKey:pem('machine'),fingerprint:fingerprint(pem('machine'))}];
 r.authorizers=[{...r.authorizers[0],publicKey:pem('approval'),fingerprint:fingerprint(pem('approval'))}];
 p.envelopePacket=signPacket('ENVELOPE',e,keys.machine.privateKey,w);
 p.permitPacket.value.registryDigest=D(r);
 p.permitPacket=signPacket('PERMIT',p.permitPacket.value,keys.approval.privateKey,w);
 const head={namespace:'fixture-authority',sequence:8,epoch:r.epoch,revisionRef:r.revisionRef,registryDigest:D(r),retirementDigest:D([]),pendingDigest:D([]),state:'READY'};
 const challenge={state:'ISSUED',value:'1'.repeat(64),audience:e.audience,namespace:head.namespace,expiresAt:1020};
 const authority={registryPacket:signPacket('REGISTRY',r,keys.root.privateKey,w),retired:[],floor:head,latestHead:head,challenge,currentProof:signed('CURRENT',{version:1,kind:'CURRENT',audience:e.audience,challenge:challenge.value,head,issuedAt:1000,expiresAt:1020},'observer')};
 const trust={registryRootPem:pem('root'),observerPem:pem('observer'),closurePem:pem('closure')};
 const verifier=new MachineVerifier({registryRootPem:trust.registryRootPem,expectedAudience:e.audience,wireVersion:2,clock:()=>1001});
 const admission={profileDigest:e.binding.profileDigest,testId:p.payload.testId,requestId:e.requestId,operationId:e.operationId,intentFingerprint:e.intentFingerprint,nonce:p.payload.nonce,receiverFence:e.receiverFence,ackRef:'fixture-ack',ackReceipt:f.expected.after.exchange.ack,providerRun:{workflowId:profile.workflowId,runId:'12',runAttempt:1,jobId:'34'}};
 const binding={namespace:'fixture-namespace',expectedAnchor:f.transitions.final.expectedAnchor,expectedMetadataDigest:'a'.repeat(64),authorityHeadDigest:D(head),challenge:challenge.value,envelopeDigest:D(e),messagePermitId:p.permitPacket.value.permitId,ackRef:admission.ackRef,ackDigest:D(admission.ackReceipt),receiverFence:e.receiverFence,providerRun:admission.providerRun};
 const fence={version:1,kind:'FENCE_CLOSED',bindingDigest:D(binding),gateDigest:'b'.repeat(64),fenceClosureRef:'fixture-closed',noEffectOccurred:true,noFurtherEffect:true,receiverFenceClosed:true,issuedAt:1000,expiresAt:1018};
 const fencePacket=signed('FENCE_CLOSED',fence,'closure');
 const permit={version:1,kind:'MARKER_PERMIT',purpose:'SYNTHETIC_I1',decision:'ALLOW',authorizationId:'marker-auth-1',approvalRef:'fixture-approval',keyId:r.authorizers[0].keyId,keyVersion:r.authorizers[0].keyVersion,bindingDigest:D(binding),fenceProofDigest:D(fencePacket),issuedAt:1001,expiresAt:1019};
 const fenceObservation={namespace:binding.namespace,operationId:e.operationId,receiverFence:e.receiverFence,fenceClosureRef:fence.fenceClosureRef,gateDigest:fence.gateDigest,state:'IRREVERSIBLY_CLOSED',effectCount:0,domainHeld:true};
 const args={binding,markerPacket:signed('MARKER_PERMIT',permit,'approval'),fencePacket,fenceObservation,authority,trust,verifier,profile,messagePacket:p,admission,now:1001};
 return {args,fence,permit,run:edit=>verifyMarkerAuthorization({...args,...edit})};
}
test('§33 exact marker projection needs current FINAL, independent closed fence and distinct signed marker permit',()=>{
 const t=fixture(),r=t.run({});assert.equal(r.status,'VERIFIED_MARKER_AUTHORIZATION');assert.equal(r.authorizationId,t.permit.authorizationId);assert.equal(r.expiresAt,1018);
});
test('§33 no marker from ordinary FINAL permit, wrong signer, altered prestate or expired proof',()=>{
 const t=fixture();
 for(const edit of [{markerPacket:t.args.messagePacket.permitPacket},{markerPacket:signed('MARKER_PERMIT',t.permit,'machine')},{fencePacket:signed('FENCE_CLOSED',t.fence,'approval')},{binding:{...t.args.binding,expectedMetadataDigest:'c'.repeat(64)}},{now:1018}])assert.throws(()=>t.run(edit));
});
test('§33 marker requires independently observed irreversible closure and held domain',()=>{
 const t=fixture();
 for(const edit of [{state:'OPEN'},{effectCount:1},{domainHeld:false},{gateDigest:'c'.repeat(64)},{receiverFence:99}])assert.throws(()=>t.run({fenceObservation:{...t.args.fenceObservation,...edit}}),{code:'S2M_GATE'});
});
test('§33 cannot reuse message permit ID, approval signature or changed latest head',()=>{
 const t=fixture();
 assert.throws(()=>t.run({markerPacket:signed('MARKER_PERMIT',{...t.permit,authorizationId:t.args.binding.messagePermitId},'approval')}),{code:'S2M_PERMIT'});
 assert.throws(()=>t.run({authority:{...t.args.authority,latestHead:{...t.args.authority.latestHead,sequence:9}}}),{code:'S2J_LATEST'});
 assert.throws(()=>t.run({admission:{...t.args.admission,operationId:'another'}}),{code:'S2M_FINAL'});
});
