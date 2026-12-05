import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {checkRuntime} from './runtime-policy.mjs';
export async function inspectRuntime(root=new URL('./',import.meta.url),options={}) {
 const read=name=>readFile(new URL(name,root),'utf8');
 const [policy,pkg,lock,pin,toml]=await Promise.all([
  read('runtime-contract.json'),read('package.json'),read('package-lock.json'),read('.node-version'),read('onreza.toml')
 ]);
 let nested={};
 if(options.curated===true){
  const [nestedPkg,nestedLock]=await Promise.all([read('onreza26/package.json'),read('onreza26/package-lock.json')]);
  nested={nestedPackageEngine:JSON.parse(nestedPkg).engines?.node,nestedLockEngine:JSON.parse(nestedLock).packages?.['']?.engines?.node};
 }
 return checkRuntime({policy:JSON.parse(policy),packageEngine:JSON.parse(pkg).engines?.node,
  lockEngine:JSON.parse(lock).packages?.['']?.engines?.node,nodeVersionFile:pin,toml,
  ...options,...nested,actualNode:process.versions.node});
}
export async function assertBuildRuntime(root,options={}) {
 const result=await inspectRuntime(root,options);
 if(result.status!=='PASS')throw Error('P22_RUNTIME_CONTRACT_BLOCKED: '+result.issues.join(','));
 return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  const args=process.argv.slice(2);
  const curated=args[0]==='--curated';if(curated)args.shift();
  let options;
  if(!args.length)options={mode:'build'};
  else if(args.length===1&&args[0]==='--runner')options={mode:'runner'};
  else if(args.length===3&&args[0]==='--provider')options={mode:'provider',providerSelector:args[1],providerActual:args[2]};
  else throw Error('USAGE');
  const result=await inspectRuntime(undefined,{...options,curated});
  console.log(JSON.stringify(result));
  if(result.status!=='PASS')process.exitCode=2;
 }catch{console.error('P22_RUNTIME_CONTRACT_INPUT_INVALID');process.exitCode=2;}
}
