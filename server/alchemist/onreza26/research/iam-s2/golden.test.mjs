import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {verify} from 'node:crypto';
import {wire} from './node_verifier.mjs';
test('independent Python-generated fixed public RSA and canonical UTF-8 vector',async()=>{
 const v=JSON.parse(await readFile(new URL('./golden-vector.json',import.meta.url),'utf8'));
 assert.equal(wire.canonical(v.value),v.canonical);
 assert.equal(wire.digest(v.value),v.digest);
 assert.equal(wire.signed('ENVELOPE',v.value),v.signingInput);
 assert.equal(verify('RSA-SHA256',Buffer.from(v.signingInput),v.publicKey,Buffer.from(v.signature,'base64url')),true);
 assert.equal(verify('RSA-SHA256',Buffer.from(wire.signed('PERMIT',v.value)),v.publicKey,Buffer.from(v.signature,'base64url')),false);
});
