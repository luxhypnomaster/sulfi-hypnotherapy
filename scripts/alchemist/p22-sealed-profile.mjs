import {createHash} from 'node:crypto';
import {resolveRegistryPlan} from './script-acl.mjs';
import {resolveProviderReadSecret} from './provider-read-secret.mjs';
import {deriveGas7Provisioning} from '../../server/alchemist/coordinator/mvp-private-bindings.mjs';
import {runtime,providerFromSealed} from './p22-execution-material.mjs';
// Reconstruct the very same plan already sealed by the successful v13
// installer. The existing read helpers resolve only the fixed registry
// and provider. Never call provisionGas7 or change any Script Property.
export async function readSealedProfile({client,identity,initialConfig,approvalRaw,readerToken,expectedRuntime=runtime}){
 const fail=c=>{throw Error(c)};
 if(initialConfig?.sourceSha!==expectedRuntime.sourceSha||initialConfig.gas7ProvisioningDigest!==expectedRuntime.provisioningDigest)fail('GATEWAY_V13_SEAL_CONFLICT');
 let a;try{a=JSON.parse(approvalRaw)}catch{fail('GATEWAY_EXISTING_PROVISIONING_MATERIAL_MISSING')}
 if(a?.provisioning?.plan?.profile?.mode!=='MVP_MANUAL')fail('GATEWAY_EXISTING_PROVISIONING_MATERIAL_MISSING');
 let q={...a.provisioning};
 if(a.registryReadback===true)q.plan=await resolveRegistryPlan(client,identity,q.plan);
 if(a.providerReadFromSecret===true)q=await resolveProviderReadSecret(q,readerToken);
 const hash=s=>createHash('sha256').update(s).digest('hex');
 if(hash(JSON.stringify(q.plan))!==expectedRuntime.provisioningDigest)fail('GATEWAY_V13_SEAL_CONFLICT');
 if(q.plan.providerRead?.credentialSha256!==hash(readerToken))fail('GATEWAY_READER_TOKEN_SEAL_CONFLICT');
 deriveGas7Provisioning(q.plan,initialConfig,expectedRuntime.sourceSha);
 return {plan:q.plan,provider:providerFromSealed(q.plan)};
}
