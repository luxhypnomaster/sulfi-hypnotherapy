import {digest} from './contracts.mjs';
import {inspectCapsuleManifest} from './capsule_zip.mjs';
import {exactFields,identifier,packageScope,transferDescriptor} from './package_manifest.mjs';
import {capsuleSha} from './capsule_models.mjs';
import {fail} from './security.mjs';

export const capability='p22.files.v2';
export const fields=(value,...keys)=>exactFields(value,new Set(keys));
export const sha=capsuleSha;
export const descriptorFields=['sha256','byteLength','mime'];
export const descriptorValid=file=>fields(file,...descriptorFields) && sha(file.sha256) &&
 transferDescriptor(file) && file.mime.startsWith('audio/');
export const exactPin=pin=>fields(pin,'contentId','revisionId','sha256','closureHash') &&
 identifier(pin.contentId) && sha(pin.revisionId) && sha(pin.sha256) && sha(pin.closureHash);
export const blobFile=file=>({...file,contentId:'p22-v2-blob-'+file.sha256,revisionId:file.sha256});
export const same=(a,b)=>a!==undefined && b!==undefined && digest(a)===digest(b);

const audioMime={mp3:'audio/mpeg',m4a:'audio/mp4',aac:'audio/aac',wav:'audio/wav',ogg:'audio/ogg'};
export function inspectMeta(scope,contentId,meta) {
 if (scope!==packageScope || !identifier(contentId) || contentId.startsWith('p22-v2-') ||
     !fields(meta,'title','manifest','files') || typeof meta.title!=='string' || !meta.title.length ||
     meta.title.length>160 || meta.title.trim()!==meta.title || /[\u0000-\u001f\u007f]/u.test(meta.title) ||
     !Array.isArray(meta.files) || meta.files.length>64 || meta.files.some(file=>!descriptorValid(file))) {
  fail('V2_META_INVALID',422);
 }
 const files=meta.files.toSorted((a,b)=>a.sha256.localeCompare(b.sha256));
 const sizes=new Map(files.map(file=>[file.sha256,file.byteLength]));
 if (sizes.size!==files.length || files.reduce((total,file)=>total+file.byteLength,0)>512*1024*1024) fail('V2_META_INVALID',422);
 const result=inspectCapsuleManifest(meta.manifest,sizes);
 if (result.roots.length!==1) fail('V2_ROOT_REQUIRED',422);
 // The capsule model validates local filenames and content hashes. Preserve the format of every blob.
 const byHash=new Map(files.map(file=>[file.sha256,file.mime]));
 for (const track of meta.manifest.records.audio_assets) {
  const extension=track.format;
  if (!extension || byHash.get(track.contentHash)!==audioMime[extension]) fail('V2_MIME_MISMATCH',422);
 }
 const {roots,closureHash}=result;
 const [root]=roots;
 const payload={schemaVersion:2,scope,contentId,title:meta.title,manifest:meta.manifest,files,roots,closureHash};
 const entry={contentId,revisionId:root.revision,sha256:digest(payload),closureHash};
 return {pin:entry,payload};
}
