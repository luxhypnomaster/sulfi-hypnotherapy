import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createGas7EffectState} from '../coordinator/gas7-effect-protocol.mjs';
const scope='scope',epoch='epoch',targetRef='target',principal='machine';
const current={record:{scope,epoch,sequence:1,operationId:'genesis'},digest:'a'.repeat(64)};
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
const sha256=s=>createHash('sha256').update(s).digest('hex');
function fixture(){
 const values=new Map(),storePort={get:k=>values.get(k)??null,set:(k,v)=>values.set(k,v),sha256};
 const create=()=>createGas7EffectState({storePort,scope,epoch,targetRef});
 const s=create();s.initialize();return {s,create};
}
const acquire=s=>s.claim(current,{operationId:'normal',kind:'P22',principal,binding:'normal-plane'});
const receipt=c=>'normal-close-'+sha256(canonical({claim:c,state:'DRAINED',scope,epoch,targetRef}));
test('persistent plane prevents admin/deploy and cannot be generically settled',()=>{
 const {s,create}=fixture(),c=acquire(s),r=create();
 assert.throws(()=>r.assertIdle(),/COMMON_EFFECT_BUSY/);
 assert.throws(()=>r.claim(current,{operationId:'deploy',kind:'DEPLOY',principal,binding:'deploy'}),/COMMON_EFFECT_BUSY/);
 assert.throws(()=>r.finish(current,c,{outcome:'SETTLED',receiptId:'normal'}),/COMMON_EFFECT_FINISH_INVALID/);
 assert.throws(()=>r.finish(current,c,{outcome:'DENIED',receiptId:receipt(c)}),/COMMON_EFFECT_FINISH_INVALID/);
 assert.deepEqual(r.read().active,c);
 const out=r.finish(current,c,{outcome:'SETTLED',receiptId:receipt(c)});
 assert.deepEqual(r.finish(current,c,{outcome:'SETTLED',receiptId:receipt(c)}),out);
 assert.equal(r.assertIdle(),true);
});
test('stale close never releases another plane',()=>{
 const {s}=fixture(),c=acquire(s);s.finish(current,c,{outcome:'SETTLED',receiptId:receipt(c)});
 const n=s.claim(current,{operationId:'next',kind:'P22',principal,binding:'normal-plane'});
 s.finish(current,c,{outcome:'SETTLED',receiptId:receipt(c)});
 assert.deepEqual(s.read().active,n);
 assert.throws(()=>s.finish(current,n,{outcome:'SETTLED',receiptId:receipt(c)}),/COMMON_EFFECT_FINISH_INVALID/);
});
