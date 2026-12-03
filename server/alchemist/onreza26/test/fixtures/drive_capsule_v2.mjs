import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DriveBinaryStore} from '../../adapters/drive_binary.mjs';

export const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
export function driveFixture(clock) {
 const objects=new Map(),sessions=new Map();
 const counts={allocations:0,writes:[],reads:[],archiveReads:0};
 const folder='synthetic-folder',permission='synthetic-owner';
 const state={failArchiveReads:false};
 const store=new DriveBinaryStore({folderId:folder,ownerPermissionId:permission,
  accessToken:async()=> 'synthetic-drive-token-value',clock:()=>clock()*1000,
  request:async(endpoint,options)=>{
   const u=new URL(endpoint);
   assert.equal(u.origin,'https://www.googleapis.com');
   assert.equal(options.redirect,'manual');
   const id=u.pathname.split('/').at(-1);
   if (id==='generateIds') return Response.json({ids:[`provider-object-${++counts.allocations}`]});
   if (u.pathname.startsWith('/upload/')) {
    if (options.method==='POST') {
     const {id,mimeType}=JSON.parse(options.body),key=`synthetic-${id}`;
     assert.equal(options.headers['X-Upload-Content-Type'],mimeType);
     sessions.set(key,{id,mime:mimeType,buffer:Buffer.alloc(0),total:Number(options.headers['X-Upload-Content-Length'])});
     return new Response(null,{headers:{Location:`https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${key}&session_crd=synthetic`}});
    }
    const entry=sessions.get(u.searchParams.get('upload_id'));
    if (!entry || objects.has(entry.id)) return new Response(null,{status:404});
    const range=options.headers['Content-Range'];
    const progress=()=>new Response(null,{status:308,headers:entry.buffer.length?{Range:`bytes=0-${entry.buffer.length-1}`}:{}});
    if (range.startsWith('bytes */')) return progress();
    const [,offset]=/^bytes (\d+)-\d+\/\d+$/.exec(range);
    assert.equal(Number(offset),entry.buffer.length);
    entry.buffer=Buffer.concat([entry.buffer,options.body]);
    counts.writes.push({hash:hash(options.body),bytes:options.body.length,mime:entry.mime});
    if (entry.buffer.length<entry.total) return progress();
    assert.equal(entry.buffer.length,entry.total);
    objects.set(entry.id,{bytes:entry.buffer,mime:entry.mime,version:'1'});
    return Response.json({id:entry.id});
   }
   const attrs={id,trashed:false,shared:false,permissions:[{id:permission,type:'user',role:'owner'}]};
   if (id===folder) return Response.json({...attrs,mimeType:'application/vnd.google-apps.folder'});
   const object=objects.get(id);
   if (!object) return new Response(null,{status:404});
   if (u.searchParams.get('alt')!=='media') return Response.json({...attrs,parents:[folder],
    mimeType:object.mime,version:object.version,sha256Checksum:hash(object.bytes),size:String(object.bytes.length)});
   if (options.headers.Range) {
    const [,start,end]=/^bytes=(\d+)-(\d+)$/.exec(options.headers.Range),bytes=object.bytes.subarray(Number(start),Number(end)+1);
    counts.reads.push({hash:hash(bytes),bytes:bytes.length,mime:object.mime});
    return new Response(bytes,{status:206,headers:{'Content-Range':`bytes ${start}-${end}/${object.bytes.length}`}});
   }
   assert.equal(options.headers['Accept-Encoding'],'identity');
   counts.archiveReads++;
   if (state.archiveDelayMs) await new Promise(resolve=>setTimeout(resolve,state.archiveDelayMs));
   if (state.failArchiveReads) return new Response(null,{status:503});
   return new Response(object.bytes,{headers:{'Content-Length':String(object.bytes.length)}});
  }});
 return {store,objects,counts,state};
}
