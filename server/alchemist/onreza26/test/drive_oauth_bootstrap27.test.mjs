import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import test from 'node:test';
import {handler,start} from '../compute.mjs';
import {driveOAuthBootstrap,driveSetupPath as path} from '../core/drive_oauth_bootstrap.mjs';
import {driveOAuthVault} from '../adapters/drive_oauth_vault.mjs';
import {googleDriveOwner} from '../adapters/drive_oauth_owner.mjs';
import {driveFileScope} from '../adapters/drive_oauth.mjs';
import {fixture} from './support.mjs';

const origin='https://staging.example.test';

async function browser(t) {
 let now=Date.now(), expectedChallenge, exchanges=0, selected=0, record;
 const vault={load:async()=>record,save:async value=>{record=value;}};
 const google={
  authorize(state,challenge) {
   expectedChallenge=challenge;
   return 'https://accounts.google.com/o/oauth2/v2/auth?state='+state;
  },
  async exchange(code,verifier) {
   exchanges++;
   assert.equal(createHash('sha256').update(verifier).digest('base64url'),expectedChallenge);
   if (code==='wrong-account') throw Object.assign(Error('provider detail'),{code:'DRIVE_OWNER_MISMATCH',status:403});
   assert.equal(code,'fixture-code');
   return {refreshToken:'fixture-ref-never-in-html',accessToken:'fixture-picker-token',ownerPermissionId:'owner'};
  },
  async verifyFolder(token,owner) {
   selected++;
   assert.equal(token,'fixture-picker-token');
   assert.equal(owner,'owner');
   return owner;
  },
 };
 const setup=driveOAuthBootstrap({origin,until:now+15*60_000,clock:()=>now,
  appId:'123',pickerKey:'fixture-browser-key-123456',folderId:'fixture-folder',google,vault});
 const server=createServer(handler({driveSetup:setup}));
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close();});
 const send=(suffix,options={})=>fetch('http://127.0.0.1:'+server.address().port+path+suffix,{
  redirect:'manual',...options,
 });
 return {send,advance:ms=>{now+=ms;},exchanges:()=>exchanges,selected:()=>selected,vault};
}
const cookieFrom = response => response.headers.get('set-cookie')?.split(';')[0];

test('bounded browser OAuth uses PKCE, exact owner and selected folder without refresh token in HTML',async t=>{
 const b=await browser(t);
 const start=()=>b.send('/start',{method:'POST',headers:{origin}});
 const page=await b.send('');
 assert.match(await page.text(),/Продолжить в Google/);
 assert.equal((await b.send('/start',{method:'POST',headers:{origin:'https://unexpected.test'}})).status,403);
 const one=await start();
 assert.equal(one.status,303);
 assert.match(one.headers.get('set-cookie'),/HttpOnly; Secure; SameSite=Lax/);
 const state=new URL(one.headers.get('location')).searchParams.get('state');
 const cookie=cookieFrom(one);
 assert.equal((await b.send('/callback?state=bad&code=fixture-code',{headers:{cookie}})).status,403);
 assert.equal((await b.send('/callback?state='+state+'&code=fixture-code')).status,403);
 assert.equal(b.exchanges(),0);
 const wrong=await b.send('/callback?state='+state+'&code=wrong-account',{headers:{cookie}});
 assert.equal(wrong.status,403);
 assert.doesNotMatch(await wrong.text(),/fixture-picker-token|provider detail/);
 const selected=await b.send('/callback?state='+state+'&code=fixture-code',{headers:{cookie}});
 assert.equal(selected.status,200);
 assert.equal(selected.headers.get('cache-control'),'no-store');
 assert.equal(selected.headers.get('referrer-policy'),'origin');
 const html=await selected.text();
 assert.match(html,/history.replaceState/);
 assert.match(html,/fixture-picker-token/);
 assert.doesNotMatch(html,/fixture-ref-never-in-html/);
 const newCookie=cookieFrom(selected);
 const finish=(folderId,jar=newCookie)=>b.send('/finish',{method:'POST',
  headers:{origin,cookie:jar},body:new URLSearchParams({folderId}),
 });
 assert.equal((await finish('different-folder')).status,403);
 assert.equal((await finish('fixture-folder',cookie)).status,403);
 assert.equal(b.selected(),0);
 const result=await finish('fixture-folder');
 assert.equal(result.status,200);
 assert.match(await result.text(),/P22 Drive подключён/);
 assert.equal(b.selected(),1);
 assert.equal((await b.vault.load()).refreshToken,'fixture-ref-never-in-html');
 assert.equal((await finish('fixture-folder')).status,403);
 b.advance(16*60_000);
 assert.equal((await b.send('')).status,410);
});

test('vault migration is opt-in and ciphertext rejects substitution and overwrite',async t=>{
 const sample=await fixture();
 t.after(sample.close);
 const key=randomBytes(32);
 const options={pool:sample.pool,key,clientId:'fixture-client',folderId:'fixture-folder'};
 const stored={ownerPermissionId:'owner-1',refreshToken:'fixture-refresh-only'};
 const vault=driveOAuthVault(options);
 await assert.rejects(vault.load(),{code:'42P01'});
 await sample.repo.migrate({driveVault:true});
 assert.equal(await vault.load(),null);
 await vault.save(stored);
 await sample.repo.migrate({driveVault:true});
 const rows=(await sample.pool.query('SELECT * FROM p22_stage26.drive_oauth_vault')).rows;
 assert.equal(rows.length,1);
 assert.ok(!JSON.stringify(rows).includes(stored.refreshToken));
 assert.deepEqual(await driveOAuthVault(options).load(),stored);
 await assert.rejects(driveOAuthVault({...options,key:randomBytes(32)}).load(),{code:'DRIVE_VAULT_INTEGRITY'});
 await assert.rejects(vault.save({...stored,refreshToken:'different'}),{code:'DRIVE_VAULT_ALREADY_CONFIGURED'});
 await sample.pool.query("UPDATE p22_stage26.drive_oauth_vault SET owner_permission_id='forged'");
 await assert.rejects(vault.load(),{code:'DRIVE_VAULT_INTEGRITY'});
});

test('Google authorization URL requests only offline drive.file and validates selected folder',async()=>{
 const folder={id:'fixture-folder',name:'temp',shared:false,trashed:false,isAppAuthorized:true,
  mimeType:'application/vnd.google-apps.folder',parents:['fixture-parent'],
  capabilities:{canAddChildren:true},permissions:[{id:'owner',type:'user',role:'owner'}]};
 const provider=googleDriveOwner({clientId:'123-example.apps.googleusercontent.com',
  clientSecret:'fixture-secret',redirectUri:origin+path+'/callback',folderId:folder.id,
  technicalId:'fixture-parent',ownerEmail:'owner@example.test',request:async(url,options)=>{
   assert.equal(options.redirect,'manual');
   assert.ok(url.startsWith('https://www.googleapis.com/drive/v3/files/fixture-folder?'));
   return Response.json(folder);
  }});
 const qs=new URL(provider.authorize('test-state','test-challenge')).searchParams;
 assert.equal(qs.get('scope'),driveFileScope);
 assert.equal(qs.get('access_type'),'offline');
 assert.equal(qs.get('prompt'),'consent');
 assert.equal(qs.get('include_granted_scopes'),'false');
 assert.equal(qs.get('code_challenge'),'test-challenge');
 assert.equal(qs.get('code_challenge_method'),'S256');
 assert.equal(qs.get('redirect_uri'),origin+path+'/callback');
 assert.equal(await provider.verifyFolder('fixture-access','owner'),'owner');
 folder.isAppAuthorized=false;
 await assert.rejects(provider.verifyFolder('fixture-access','owner'),{code:'DRIVE_FOLDER_SCOPE'});
 folder.isAppAuthorized=true;
 folder.parents=['other'];
 await assert.rejects(provider.verifyFolder('fixture-access','owner'),{code:'DRIVE_FOLDER_SCOPE'});
});

test('deactivated bootstrap route has no side effect',async t=>{
 const server=createServer(handler());
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close();});
 assert.equal((await fetch('http://127.0.0.1:'+server.address().port+path)).status,404);
});

test('restarting after enrollment expiry keeps health available and does not require SQL or credentials',async t=>{
 const reservation=createServer();
 reservation.listen(0,'127.0.0.1');
 await once(reservation,'listening');
 const port=reservation.address().port;
 await new Promise(resolve=>reservation.close(resolve));
 const server=await start({PORT:String(port),P22_ENVIRONMENT:'staging',
  P22_DRIVE_BOOTSTRAP:'enabled',P22_DRIVE_BOOTSTRAP_UNTIL_MS:String(Date.now()-1000)});
 await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close();});
 const origin='http://127.0.0.1:'+port;
 assert.equal((await fetch(origin+'/healthz')).status,200);
 assert.equal((await fetch(origin+path)).status,404);
});
