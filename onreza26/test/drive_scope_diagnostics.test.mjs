import test from 'node:test';
import assert from 'node:assert/strict';
import {DriveBinaryStore} from '../adapters/drive_binary.mjs';

const valid = {id:'folder',trashed:false,shared:false,mimeType:'application/vnd.google-apps.folder',permissions:[{id:'owner',type:'user',role:'owner'}]};
const store = row => new DriveBinaryStore({folderId:'folder',ownerPermissionId:'owner',accessToken:async()=> 'synthetic_token_1234567890',request:async()=>new Response(JSON.stringify(row),{status:200})});
test('private Drive folder accepted',async()=>{await store(valid).checkFolder();});
for (const [reason,patch] of [
 ['FILE_ID',{id:'other'}],
 ['TRASH_STATE',{trashed:true}],
 ['SHARED_STATE',{shared:true}],
 ['OWNER_PERMISSION',{permissions:[{id:'other',type:'user',role:'owner'}]}],
 ['PERMISSION_COUNT',{permissions:[...valid.permissions,{id:'other',type:'user',role:'reader'}]}],
 ['LINK_PERMISSION',{permissions:[...valid.permissions,{type:'anyone',role:'reader',allowFileDiscovery:false}]}],
]) {
 test('Drive scope denial '+reason,async()=>{
  await assert.rejects(store({...valid,...patch}).checkFolder(),e=>e.code==='DRIVE_PRIVATE_SCOPE'&&e.status===503&&e.scopeReasons.includes(reason));
 });
}
