// Validate the installed immutable JVM distribution, not the Java classpath
// expression as a single filesystem filename. No JVM rebuild or new verifier.
import {access,constants,readFile,readdir,lstat} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
const fail=()=>{throw Error('IAM_MVP_ATTESTATION_PACKAGE_REQUIRED');};
export function packagedAttestationPaths(){
 const root=fileURLToPath(new URL('../../vendor/iam-attestation/',import.meta.url));
 return {javaPath:join(root,'jre','bin','java'),classpath:join(root,'lib','*')};
}
export async function verifyPackagedAttestationPaths({javaPath,classpath,bundleRoot=fileURLToPath(new URL('../../vendor/iam-attestation/',import.meta.url))}){
 const root=bundleRoot,lib=join(root,'lib'),java=join(root,'jre','bin','java');
 if(!isAbsolute(root)||javaPath!==java||classpath!==join(lib,'*'))fail();
 try{
  const manifest=await readFile(join(root,'SHA256SUMS'),'utf8'),expected=[];
  for(const line of manifest.split('\n')){
   if(!line.includes('  lib/'))continue;
   const match=/^[a-f0-9]{64}  lib\/([A-Za-z0-9_.-]+\.jar)$/.exec(line);
   if(!match||expected.includes(match[1]))fail();
   expected.push(match[1]);
  }
  if(!expected.includes('keyattestation.jar')||expected.length<2)fail();
  const actual=(await readdir(lib,{withFileTypes:true}));
  if(actual.length!==expected.length||actual.some(e=>!e.isFile()||!expected.includes(e.name)))fail();
  if(!(await lstat(java)).isFile())fail();
  await access(java,constants.X_OK);
  for(const name of expected)await access(join(lib,name),constants.R_OK);
 }catch{fail();}
}
