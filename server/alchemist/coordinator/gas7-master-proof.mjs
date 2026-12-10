// GAS7-only use of the already deployed R1 P22_STEPUP_V1 transcript.
// No P22 bearer, SQL session, new identity provider or renewable login.
const fail=code=>{throw Error(code);};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const opaque=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{43}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.prototype.hasOwnProperty.call(v,x));
function canonical(v){
 if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';
 if(v&&typeof v==='object')return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
 if(v===null||typeof v==='string'||typeof v==='boolean'||Number.isSafeInteger(v))return JSON.stringify(v);
 fail('AUTHORITY_ACTION_INVALID');
}
function bytesHex(bytes){return Array.from(bytes,b=>('0'+((b+256)%256).toString(16)).slice(-2)).join('');}
export function createGas7ProofPrimitives({Utilities,KJUR,KEYUTIL,nonceSeed}){
 if(!Utilities||!KJUR?.crypto?.Signature||typeof KEYUTIL?.getKey!=='function'||!opaque(nonceSeed))fail('GAS7_PROOF_CONFIG');
 const decode=s=>Utilities.base64DecodeWebSafe(s);
 const encode=b=>Utilities.base64EncodeWebSafe(b).replace(/=+$/,'');
 const seed=decode(nonceSeed);
 if(seed.length!==32||encode(seed)!==nonceSeed)fail('GAS7_PROOF_CONFIG');
 const hashBytes=s=>typeof s==='string'?Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,s,Utilities.Charset.UTF_8):Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,s);
 const hashHex=s=>bytesHex(hashBytes(s));
 const hashUrl=s=>encode(hashBytes(s));
 function mintOpaque(){
  // Secret-keyed generation in the existing protected GAS custody. UUID
  // alone is not treated as a cryptographically secure nonce.
  const input='GAS7_R1_CHALLENGE_V1:'+Utilities.getUuid()+':'+Utilities.getUuid();
  const raw=Utilities.computeHmacSha256Signature(Utilities.newBlob(input).getBytes(),seed);
  return encode(raw);
 }
 function parseKey(spki,fingerprint){
  if(typeof spki!=='string'||!/^[A-Za-z0-9_-]{1,683}$/.test(spki)||!sha(fingerprint))return null;
  const der=decode(spki);
  if(encode(der)!==spki||bytesHex(hashBytes(der))!==fingerprint)return null;
  // Match R1's canonical uncompressed P-256 SPKI, not another DER encoding.
  const hex=bytesHex(der);
  if(!/^3059301306072a8648ce3d020106082a8648ce3d03010703420004[0-9a-f]{128}$/.test(hex))return null;
  const key=KEYUTIL.getKey(hex,null,'pkcs8pub');
  return key&&['secp256r1','prime256v1','P-256'].includes(key.curveName)?key:null;
 }
 function verifyKey(spki,fingerprint){try{return parseKey(spki,fingerprint)!==null;}catch{return false;}}
 function verifyP256(spki,fingerprint,transcript,signature){
  try{
   if(typeof signature!=='string'||!/^[A-Za-z0-9_-]{11,108}$/.test(signature))return false;
   const key=parseKey(spki,fingerprint),sig=decode(signature);
   if(!key||encode(sig)!==signature||sig.length<8||sig.length>80)return false;
   // Node R1 verifies a DER ECDSA signature. Require canonical two-INTEGER encoding.
   const h=bytesHex(sig);
   if(h.length<16||h.length>144||h.slice(0,2)!=='30'||parseInt(h.slice(2,4),16)*2!==h.length-4)return false;
   let i=4;
   for(let k=0;k<2;k++){
    if(h.slice(i,i+2)!=='02')return false;
    const n=parseInt(h.slice(i+2,i+4),16);i+=4;
    if(!Number.isInteger(n)||n<1||n>33||i+2*n>h.length)return false;
    const first=parseInt(h.slice(i,i+2),16),second=parseInt(h.slice(i+2,i+4),16);
    if(first>=128||(n===33&&first!==0)||(n>1&&first===0&&second<128))return false;
    i+=2*n;
   }
   if(i!==h.length)return false;
   const verifier=new KJUR.crypto.Signature({alg:'SHA256withECDSA'});
   verifier.init(key);verifier.updateString(transcript);
   return verifier.verify(bytesHex(sig))===true;
  }catch{return false;}
 }
 return Object.freeze({mintOpaque,hashHex,hashUrl,verifyP256,verifyKey});
}
export function createGas7MasterProof({storePort,environment,audience,googleAudience,primitives,verifyGoogle,clock=()=>Date.now()}){
 if(![environment,audience].every(id)||typeof googleAudience!=='string'||!googleAudience||
  [storePort?.get,storePort?.set,primitives?.mintOpaque,primitives?.hashHex,primitives?.hashUrl,primitives?.verifyP256,verifyGoogle,clock].some(f=>typeof f!=='function'))fail('GAS7_PROOF_CONFIG');
 const key='gas7.iam.masterChallenges.v1',memo=new Map();
 const actionHash=a=>primitives.hashHex(canonical(a));
 const transcript=c=>['P22_STEPUP_V1',c.environment,c.audience,c.challengeId,c.nonce,c.sid,c.uid,c.iid,c.actionHash,c.createdAt,c.expiresAt];
 const googleNonce=c=>primitives.hashUrl(JSON.stringify(['P22_STEPUP_GOOGLE_V1',...transcript(c)]));
 function select(current,uid,iid){
  const p=current.record.authority,a=p.accounts.find(x=>x.uid===uid),d=p.installations.find(x=>x.iid===iid),l=p.links.find(x=>x.uid===uid&&x.iid===iid);
  if(!a||!d||!l||a.blocked||d.blocked||!['OWNER','ADMIN'].includes(a.role)||
     d.product!=='MASTER'||l.product!=='MASTER'||d.deviceMode!=='PERSONAL'||l.deviceMode!=='PERSONAL'||l.status!=='ACTIVE'||l.admissionScope!=='STAFF'||l.staffRoleVersion!==a.roleVersion)fail('AUTHORITY_ACTOR_DENIED');
  return {a,d,l};
 }
 function load(){
  const raw=storePort.get(key);if(raw===null)return [];
  let s;try{s=JSON.parse(raw);}catch{fail('GAS7_CHALLENGE_STATE');}
  if(!Array.isArray(s)||s.length>8||s.some(x=>!x?.challenge||!opaque(x.challenge.challengeId)||!sha(x.digest)))fail('GAS7_CHALLENGE_STATE');
  return s;
 }
 function save(s){const raw=JSON.stringify(s);if(raw.length>8000)fail('GAS7_CHALLENGE_CAPACITY');storePort.set(key,raw);if(storePort.get(key)!==raw)fail('GAS7_CHALLENGE_WRITE_UNKNOWN');}
 // Caller holds the same authority ScriptLock throughout issue/verify/consume.
 function issue(current,{uid,iid,actionHash:hash}){
  if(!id(uid)||!id(iid)||!sha(hash))fail('AUTHORITY_ACTION_INVALID');
  select(current,uid,iid);
  const now=Math.floor(clock()/1000),s=load().filter(x=>x.challenge.expiresAt>now&&x.digest===current.digest);
  const prior=s.find(x=>x.challenge.iid===iid);
  if(prior){if(prior.challenge.uid!==uid||prior.challenge.actionHash!==hash)fail('GAS7_CHALLENGE_BUSY');return {...prior.challenge,googleNonce:googleNonce(prior.challenge)};}
  if(s.length>=8)fail('GAS7_CHALLENGE_CAPACITY');
  const challengeId=primitives.mintOpaque(),nonce=primitives.mintOpaque();
  if(!opaque(challengeId)||!opaque(nonce)||challengeId===nonce||s.some(x=>x.challenge.challengeId===challengeId))fail('GAS7_CHALLENGE_RANDOM');
  const challenge={environment,audience,challengeId,nonce,sid:'gas7-'+challengeId,uid,iid,actionHash:hash,createdAt:now,expiresAt:now+180};
  save([...s,{challenge,digest:current.digest}]);return {...challenge,googleNonce:googleNonce(challenge)};
 }
 function verify({current,credential,action,consume=false,stepUp=null}){
  if(typeof credential!=='string'||credential.length>32768)fail('AUTHORITY_ACTOR_DENIED');
  let proof;try{proof=JSON.parse(credential);}catch{fail('AUTHORITY_ACTOR_DENIED');}
  if(!exact(proof,['challengeId','idToken','signature'])||!opaque(proof.challengeId)||
    typeof proof.idToken!=='string'||proof.idToken.length>16384||
    typeof proof.signature!=='string'||proof.signature.length>108||
    stepUp!==null&&canonical(stepUp)!==canonical(proof))fail('AUTHORITY_ACTOR_DENIED');
  const hash=actionHash(action),now=Math.floor(clock()/1000),memoKey=primitives.hashHex(credential);
  // Only for repeated calls inside this one GAS invocation, e.g. passive status.
  // Never crosses requests. Exact current floor/action and expiry rechecked.
  const cached=memo.get(memoKey);
  if(cached){
   if(cached.digest!==current.digest||cached.hash!==hash||cached.verified.expiresAtMs<=clock())fail('AUTHORITY_ACTOR_DENIED');
   select(current,cached.verified.uid,cached.verified.iid);return cached.verified;
  }
  const s=load(),entry=s.find(x=>x.challenge.challengeId===proof.challengeId),c=entry?.challenge;
  if(!c||entry.digest!==current.digest||c.environment!==environment||c.audience!==audience||
   c.sid!=='gas7-'+c.challengeId||c.actionHash!==hash||c.createdAt>now||c.expiresAt<=now)fail('AUTHORITY_ACTOR_DENIED');
  const {a,d,l}=select(current,c.uid,c.iid),nonce=googleNonce(c);
  const g=verifyGoogle(proof.idToken,nonce,googleAudience);
  if(g?.iss!=='https://accounts.google.com'||g.aud!==googleAudience||g.sub!==a.subject||
   g.nonce!==nonce||g.emailVerified!==true||!Number.isSafeInteger(g.exp)||g.exp<=now)fail('AUTHORITY_ACTOR_DENIED');
  if(primitives.verifyP256(d.publicKeySpki,d.keyFingerprint,JSON.stringify([...transcript(c),primitives.hashHex(proof.idToken)]),proof.signature)!==true)fail('AUTHORITY_ACTOR_DENIED');
  const verified={verified:true,issuer:a.issuer,subject:a.subject,uid:a.uid,iid:d.iid,product:'MASTER',roleVersion:a.roleVersion,
   userGeneration:a.userGeneration,keyFingerprint:d.keyFingerprint,keyVersion:d.keyVersion,installationGeneration:d.installationGeneration,
   trustRevision:l.trustRevision,expiresAtMs:Math.min(g.exp,c.expiresAt)*1000};
  if(consume){save(s.filter(x=>x!==entry));memo.set(memoKey,{digest:current.digest,hash,verified});}
  return verified;
 }
 return Object.freeze({issue,verify,actionHash});
}
