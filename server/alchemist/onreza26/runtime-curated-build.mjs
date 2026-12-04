// Candidate template for the ROOT build.mjs of an isolated curated release package.
// Do not use in the historical approved package or deploy without provider admission.
import {cp,mkdir,writeFile} from 'node:fs/promises';
import {assertBuildRuntime} from './runtime-check.mjs';
import {expectedPolicy} from './runtime-policy.mjs';
const root=new URL('./',import.meta.url),out=new URL('./dist/',root);
await assertBuildRuntime(root,{curated:true});
await mkdir(new URL('.onreza/',out),{recursive:true});
for(const n of ['onreza26','experimental'])await cp(new URL(n,root),new URL(n,out),{recursive:true});
await cp(new URL('onreza.rules.toml',root),new URL('onreza.rules.toml',out));
await cp(new URL('runtime-manifest.json',root),new URL('.onreza/manifest.json',out));
await writeFile(new URL('runtime-build-receipt.json',out),JSON.stringify({profile:expectedPolicy.profile,engineSelector:expectedPolicy.engineSelector,minimumNode:expectedPolicy.minimumNode,runnerNode:expectedPolicy.runnerNode,providerProfile:expectedPolicy.providerProfile,providerBuildTarget:expectedPolicy.providerBuildTarget,buildNode:process.versions.node,providerAdmission:'NOT_ATTESTED'},null,2));
