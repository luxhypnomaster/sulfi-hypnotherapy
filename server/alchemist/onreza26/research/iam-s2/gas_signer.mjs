// Portable GAS V8 adapter candidate. No Apps Script deployment or property
// reads; caller supplies protected key and Utilities. Actual GAS execution is
// NOT_RUN. Verification of incoming RSA/JWT remains separate S2-D work.
import {createWire} from './wire.mjs';
export function createGasSigner(utilities,{version=1}={}){
 if(typeof utilities?.computeDigest!=='function'||typeof utilities?.computeRsaSha256Signature!=='function'||typeof utilities?.base64EncodeWebSafe!=='function')throw Error('S2_GAS_UTILITIES_REQUIRED');
 const sha256=s=>utilities.computeDigest(utilities.DigestAlgorithm.SHA_256,s,utilities.Charset.UTF_8)
  .map(b=>(b&255).toString(16).padStart(2,'0')).join('');
 const wire=createWire(sha256,{version});
 return {wire,signEnvelope(value,privateKey){
  const bytes=utilities.computeRsaSha256Signature(wire.signed('ENVELOPE',value),privateKey,utilities.Charset.UTF_8);
  return {value,signature:utilities.base64EncodeWebSafe(bytes).replace(/=+$/,'')};
 }};
}
