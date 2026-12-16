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

test('real build resolves default bundle root in dist and relocated output',async t=>{
 const {cp,rename}=await import('node:fs/promises');
 const {execFile}=await import('node:child_process');
 const {promisify}=await import('node:util');
 const {fileURLToPath,pathToFileURL}=await import('node:url');
 const workspace=await mkdtemp(join(tmpdir(),'p22-build-layout-'));
 t.after(()=>rm(workspace,{recursive:true,force:true}));
 const modulePath='onreza26/research/iam/attestation-runtime-paths.mjs';
 const bundlePath='onreza26/vendor/iam-attestation';
 const repoRoot=fileURLToPath(new URL('../../',import.meta.url));
 await mkdir(join(workspace,'onreza26','research','iam'),{recursive:true});
 await mkdir(join(workspace,'experimental'));
 await cp(join(repoRoot,'build.mjs'),join(workspace,'build.mjs'));
 await cp(join(repoRoot,modulePath),join(workspace,modulePath));
 for(const name of ['onreza.rules.toml','runtime-manifest.json'])await cp(join(repoRoot,name),join(workspace,name));
 const f=await fixture(t);
 const sourceRoot=join(workspace,bundlePath);
 await mkdir(join(workspace,'onreza26','vendor'),{recursive:true});
 await cp(f.bundleRoot,sourceRoot,{recursive:true});
 await promisify(execFile)(process.execPath,['build.mjs'],{cwd:workspace});
 const profile=root=>({javaPath:join(root,'jre','bin','java'),classpath:join(root,'lib','*')});
 const builtRoot=join(workspace,'dist',bundlePath);
 const built=await import(pathToFileURL(join(workspace,'dist',modulePath)).href);
 assert.deepEqual(built.packagedAttestationPaths(),profile(builtRoot));
 await built.verifyPackagedAttestationPaths(built.packagedAttestationPaths());
 await assert.rejects(built.verifyPackagedAttestationPaths(profile(sourceRoot)),/IAM_MVP_ATTESTATION_PACKAGE_REQUIRED/);
 await rename(join(workspace,'dist'),join(workspace,'output'));
 const relocated=await import(pathToFileURL(join(workspace,'output',modulePath)).href);
 const outputRoot=join(workspace,'output',bundlePath);
 assert.deepEqual(relocated.packagedAttestationPaths(),profile(outputRoot));
 await relocated.verifyPackagedAttestationPaths(relocated.packagedAttestationPaths());
 await assert.rejects(relocated.verifyPackagedAttestationPaths(profile(builtRoot)),/IAM_MVP_ATTESTATION_PACKAGE_REQUIRED/);
 await chmod(profile(outputRoot).javaPath,0o600);
 await assert.rejects(relocated.verifyPackagedAttestationPaths(profile(outputRoot)),/IAM_MVP_ATTESTATION_PACKAGE_REQUIRED/);
});
