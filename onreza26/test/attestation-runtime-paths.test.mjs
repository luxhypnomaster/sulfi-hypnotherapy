import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,chmod,symlink,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {verifyPackagedAttestationPaths} from '../research/iam/attestation-runtime-paths.mjs';
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'p22-runtime-paths-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const lib=join(root,'lib'),javaPath=join(root,'jre','bin','java'),classpath=join(lib,'*');
 await mkdir(join(root,'jre','bin'),{recursive:true});await mkdir(lib);
 await writeFile(javaPath,'synthetic executable',{mode:0o700});
 const names=['keyattestation.jar','gson.jar','kotlin-stdlib.jar'];
 for(const n of names)await writeFile(join(lib,n),'synthetic jar');
 await writeFile(join(root,'SHA256SUMS'),names.map(n=>'a'.repeat(64)+'  lib/'+n).join('\n')+'\n');
 return {bundleRoot:root,javaPath,classpath,lib};
}
test('real Java wildcard is not a literal file; validate packaged jars instead',async t=>{
 const f=await fixture(t);await assert.rejects(access(f.classpath),{code:'ENOENT'});
 await verifyPackagedAttestationPaths(f);
});
test('reject incomplete or extra packaged dependency set',async t=>{
 const f=await fixture(t);await rm(join(f.lib,'gson.jar'));
 await assert.rejects(verifyPackagedAttestationPaths(f),/IAM_MVP_ATTESTATION_PACKAGE_REQUIRED/);
 await writeFile(join(f.lib,'gson.jar'),'synthetic');await writeFile(join(f.lib,'extra.jar'),'synthetic');
 await assert.rejects(verifyPackagedAttestationPaths(f),/IAM_MVP_ATTESTATION_PACKAGE_REQUIRED/);
});
test('reject paths outside exact packaged runtime, literal jar and symlink dependency',async t=>{
 const f=await fixture(t);
 for(const q of [{...f,javaPath:'/usr/bin/java'},{...f,classpath:join(f.lib,'keyattestation.jar')},{...f,classpath:'/tmp/*'}])
  await assert.rejects(verifyPackagedAttestationPaths(q),/IAM_MVP_ATTESTATION_PACKAGE_REQUIRED/);
 await rm(join(f.lib,'gson.jar'));await symlink(join(f.lib,'keyattestation.jar'),join(f.lib,'gson.jar'));
 await assert.rejects(verifyPackagedAttestationPaths(f),/IAM_MVP_ATTESTATION_PACKAGE_REQUIRED/);
});
test('reject nonexecutable packaged Java and duplicate manifest entry',async t=>{
 const f=await fixture(t);await chmod(f.javaPath,0o600);
 await assert.rejects(verifyPackagedAttestationPaths(f),/IAM_MVP_ATTESTATION_PACKAGE_REQUIRED/);
 await chmod(f.javaPath,0o700);
 await writeFile(join(f.bundleRoot,'SHA256SUMS'),('a'.repeat(64)+'  lib/keyattestation.jar\n').repeat(2));
 await assert.rejects(verifyPackagedAttestationPaths(f),/IAM_MVP_ATTESTATION_PACKAGE_REQUIRED/);
});
