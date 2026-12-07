import {cp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const root=new URL('./',import.meta.url),out=new URL('./dist/',root);
await mkdir(new URL('.onreza/',out),{recursive:true});
for(const n of ['core','adapters','sql','compute.mjs','backup-operator.mjs','light.nrz-fn.mjs','native-probe.nrz-fn.mjs','package.json','package-lock.json','onreza.rules.toml'])await cp(new URL(n,root),new URL('onreza26/'+n,out),{recursive:true});
await mkdir(new URL('onreza26/research/',out),{recursive:true});
for(const name of ['drive27.mjs','drive27_checks.mjs'])await cp(new URL('research/'+name,root),new URL('onreza26/research/'+name,out));
// IAM-MVP-FINAL-01: carry only the admitted R1 source closure into the serving context.
// This neither enables R1 nor executes preview SQL or builds the JVM verifier.
const iamFiles=[
 'SCHEMA_CONTRACT.json',
 '009_iam_trust_preview.sql',
 '010_iam_cutover_preview.sql',
 '011_iam_operations_preview.sql',
 '012_iam_auth_ephemeral_preview.sql',
 'p22_iam_candidate.mjs',
 'gas7_authority_reader.mjs',
 'r1-authority-codec.mjs',
 'gas7_r1_bindings.mjs',
 'gas7_effect_client.mjs',
 'mvp_host_bindings.mjs',
 'strict_runtime.mjs',
 'p22_application.mjs',
 'p22_r1_operations.mjs',
 'renewable_gateway.mjs',
 'renewable_token.mjs',
 'renewable_http.mjs',
 'android_attestation.mjs',
 'android_build_policy.mjs',
 'auth_rate_gate.mjs',
 'bound_session.mjs',
 'durable_download.mjs',
 'enrollment_crypto.mjs',
 'enrollment_google.mjs',
 'enrollment_repository.mjs',
 'issue_access.mjs',
 'renewable_admin.mjs',
 'resume_crypto.mjs',
 'resume_repository.mjs',
 'security_revision.mjs',
 'special_role_docs.mjs',
 'special_role_publication.mjs',
 'special_role_register.mjs',
 'special_role_sql.mjs',
 'stepup_repository.mjs',
 'trust_control.mjs',
 'special_role_docs_transport.mjs',
 'restore_quarantine.mjs',
 'attestation-jvm/AttestationCli.kt',
];
const iamOut=new URL('onreza26/research/iam/',out);
await rm(iamOut,{recursive:true,force:true});
for(const name of iamFiles){
 const dest=new URL(name,iamOut);
 await mkdir(new URL('./',dest),{recursive:true});
 await cp(new URL('research/iam/'+name,root),dest);
}
await cp(new URL('onreza.rules.toml',root),new URL('onreza.rules.toml',out));
await mkdir(new URL('experimental/',out),{recursive:true});
const old=new URL('../experimental/catalog_snapshot.cjs',root),data=await readFile(old);
await writeFile(new URL('experimental/catalog_snapshot.cjs',out),data);
for(const name of ['backup22.cjs','project_store22.cjs'])await cp(new URL('../experimental/'+name,root),new URL('experimental/'+name,out));
const manifest={version:2,layers:[{name:'protocol22-api',target:'COMPUTE',directory:'.',entry:'onreza26/compute.mjs',runtime:{network:{schemaVersion:'COMPUTE_NETWORK_V1',exposure:'PUBLIC',ports:[{name:'http',protocol:'http',port:3000,binding:'primary'}],readiness:{protocol:'http',port:'http',path:'/healthz'},allowFrom:[]}}}],routes:[{pattern:'^/.*$',layer:'protocol22-api'}]};
await writeFile(new URL('.onreza/manifest.json',out),JSON.stringify(manifest,null,2));
await writeFile(new URL('build-receipt.json',out),JSON.stringify({schemaVersion:1,environment:'staging',existingVerifierSHA256:createHash('sha256').update(data).digest('hex'),functions:'self-contained entry, CLI preflight NOT_RUN',nativeArtifacts:false},null,2));
console.log('Curated context ready; provider CLI preflight still required.');
