import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import test from 'node:test';
import {handler,start} from '../compute.mjs';
import {driveOAuthBootstrap,driveSetupPath as path,driveBootstrapWindowMs} from '../core/drive_oauth_bootstrap.mjs';
import {driveRotationPinPath,driveRotationPin,driveRotationPinWindow} from '../core/drive_rotation_pin.mjs';
import {driveOAuthVault} from '../adapters/drive_oauth_vault.mjs';
import {googleDriveOwner} from '../adapters/drive_oauth_owner.mjs';
import {driveFileScope} from '../adapters/drive_oauth.mjs';
import {fixture} from './support.mjs';

const origin='https://staging.example.test';

async function browser(t,windowMs=15*60_000,{rotate=false,failRefresh=false}={}) {
 let now=Date.now(), expectedChallenge, exchanges=0, selected=0, record;
 const old={ownerPermissionId:'owner',refreshToken:'old-fixture-grant'};
 if (rotate) record=old;
 const expected='a'.repeat(64);
 const vault={
  load:async()=>record,
  save:async value=>{assert.equal(rotate,false);record=value;},
  async checkRotation(owner,fingerprint) {
   assert.equal(owner,old.ownerPermissionId);
   assert.equal(fingerprint,expected);
   assert.equal(record,old);
  },
  async replace(value,fingerprint) {
   await vault.checkRotation(value.ownerPermissionId,fingerprint);
   record=value;
  },
 };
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
 const setup=driveOAuthBootstrap({origin,until:now+windowMs,clock:()=>now,
  appId:'123',pickerKey:'fixture-browser-key-123456',folderId:'fixture-folder',google,vault,
  ...(rotate?{rotationExpected:expected,verifyRotatedGrant:async()=>{
   assert.equal((await vault.load()).refreshToken,'fixture-ref-never-in-html');
   if (failRefresh) throw Object.assign(Error('provider detail'),{code:'DRIVE_AUTH_REQUIRED'});
  }}:{})});
 const server=createServer(handler({env:{P22_SERVICE_MODE:'NORMAL'},driveSetup:setup}));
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
 for (const suffix of ['?utm_source=chat','/','/?utm_source=chat']) {
  const entry=await b.send(suffix);
  assert.equal(entry.status,200);
  assert.match(await entry.text(),/Продолжить в Google/);
  assert.equal(entry.headers.get('set-cookie'),null);
 }
 const page=await b.send('');
 assert.match(await page.text(),/Продолжить в Google/);
 assert.equal(page.headers.get('referrer-policy'),'same-origin');
 assert.match(page.headers.get('content-security-policy'),/form-action 'self' https:\/\/accounts\.google\.com;/);
 assert.equal((await b.send('/start',{method:'POST'})).status,403);
 assert.equal((await b.send('/start',{method:'POST',headers:{origin:'null'}})).status,403);
 assert.equal((await b.send('/start',{method:'POST',headers:{origin:'https://unexpected.test'}})).status,403);
 const one=await start();
 assert.equal(one.status,303);
 assert.equal(one.headers.get('referrer-policy'),'no-referrer');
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
 assert.match(selected.headers.get('content-security-policy'),/form-action 'self';/);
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

test('rotation reads back the replaced Vault grant and consumes the window even if refresh fails',async t=>{
 for (const failRefresh of [false,true]) {
  const b=await browser(t,15*60_000,{rotate:true,failRefresh});
  const initial=await b.send('/start',{method:'POST',headers:{origin}});
  const state=new URL(initial.headers.get('location')).searchParams.get('state');
  const selected=await b.send('/callback?state='+state+'&code=fixture-code',{headers:{cookie:cookieFrom(initial)}});
  assert.equal(selected.status,200);
  const finished=await b.send('/finish',{method:'POST',headers:{origin,cookie:cookieFrom(selected)},
   body:new URLSearchParams({folderId:'fixture-folder'})});
  assert.equal(finished.status,failRefresh?503:200);
  const marker=failRefresh?'DRIVE_ROTATION_SAVED_REFRESH_FAILED':'DRIVE_ROTATION_VERIFIED';
  if(failRefresh) assert.match(await finished.text(),new RegExp(marker));
  const closed=await b.send('');
  assert.equal(closed.status,410);
  assert.match(await closed.text(),new RegExp(marker));
  assert.equal((await b.send('/start',{method:'POST',headers:{origin}})).status,410);
 }
});

test('rotation fingerprint reads one exact vault revision and requires authorized staging window',async t=>{
 let now=Date.now(), calls=0;
 const cap=randomBytes(32).toString('base64url');
 const env={P22_ENVIRONMENT:'staging',P22_DRIVE_ROTATION_PIN_UNTIL_MS:String(now+60_000),
  P22_DRIVE_ROTATION_PIN_CAP_SHA256:createHash('sha256').update(cap).digest('hex')};
 const window=driveRotationPinWindow(env,now), fingerprint='a'.repeat(64);
 assert.equal(driveRotationPinWindow({...env,P22_ENVIRONMENT:'production'},now),null);
 const server=createServer(handler({env:{P22_SERVICE_MODE:'NORMAL'},rotationPin:driveRotationPin(window,async()=>{calls++;return fingerprint;},()=>now)}));
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close();});
 const send=options=>fetch('http://127.0.0.1:'+server.address().port+driveRotationPinPath,options);
 const headers={authorization:'Bearer '+cap};
 assert.equal((await send()).status,401);
 assert.equal((await send({headers,method:'POST'})).status,405);
 assert.equal(calls,0);
 assert.deepEqual(await (await send({headers})).json(),{fingerprint});
 assert.equal((await send({headers})).status,409);
 now=window.until;
 assert.equal((await send({headers})).status,410);
 assert.equal(calls,1);
});

test('bootstrap accepts a three-hour absolute window and expires without renewal',async t=>{
 assert.equal(driveBootstrapWindowMs,3*60*60_000);
 const b=await browser(t,driveBootstrapWindowMs);
 assert.equal((await b.send('')).status,200);
 b.advance(31*60_000);
 assert.equal((await b.send('')).status,200);
 b.advance(driveBootstrapWindowMs-31*60_000);
 assert.equal((await b.send('')).status,410);
 const now=Date.now();
 assert.throws(()=>driveOAuthBootstrap({origin,until:now+driveBootstrapWindowMs+1,
  clock:()=>now,appId:'123',pickerKey:'fixture-browser-key-123456',
  folderId:'fixture-folder',google:{},vault:{}}),{code:'DRIVE_SETUP_CONFIG_REQUIRED'});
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

test('reauthorization replaces one expected ciphertext for the same owner',async t=>{
 const sample=await fixture();
 t.after(sample.close);
 await sample.repo.migrate({driveVault:true});
 const vault=driveOAuthVault({pool:sample.pool,key:randomBytes(32),clientId:'fixture-client',folderId:'fixture-folder'});
 const original={ownerPermissionId:'owner-1',refreshToken:'fixture-original'};
 const next={...original,refreshToken:'fixture-rotated'};
 await vault.save(original);
 const {rows}=await sample.pool.query('SELECT encrypted_refresh_token FROM p22_stage26.drive_oauth_vault');
 const expected=createHash('sha256').update(rows[0].encrypted_refresh_token).digest('hex');
 assert.equal(await vault.rotationFingerprint(),expected);
 await assert.rejects(vault.replace({...next,ownerPermissionId:'different-owner'},expected),{code:'DRIVE_VAULT_ROTATION_STALE'});
 await assert.rejects(vault.replace(next,'unset'),{code:'DRIVE_VAULT_ROTATION_CONFIG'});
 assert.deepEqual(await vault.load(),original);
 await assert.rejects(vault.replace(original,expected),{code:'DRIVE_ROTATION_REUSED_GRANT'});
 await vault.checkRotation(next.ownerPermissionId,expected);
 await vault.replace(next,expected);
 assert.deepEqual(await vault.load(),next);
 await assert.rejects(vault.replace(original,expected),{code:'DRIVE_VAULT_ROTATION_STALE'});
 assert.deepEqual(await vault.load(),next);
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

test('deployment configuration derives Google callback only from an exact HTTPS OAuth origin',async t=>{
 const flags={P22_ENVIRONMENT:'staging',P22_DRIVE_BOOTSTRAP:'enabled',
  P22_DRIVE_BOOTSTRAP_UNTIL_MS:String(Date.now()+60_000),P22_STAGE26_DATABASE_URL:'postgresql://localhost/unused',
  P22_DRIVE_PICKER_APP_ID:'48133443133',P22_DRIVE_CLIENT_ID:'48133443133-fixture.apps.googleusercontent.com',
  P22_DRIVE_CLIENT_SECRET:'fixture-secret',P22_DRIVE_PICKER_KEY:'fixture-browser-key-123456',
  P22_DRIVE_VAULT_KEY:randomBytes(32).toString('base64'),P22_DRIVE_OWNER_EMAIL:'owner@example.test',
  P22_DRIVE_PROBE_FOLDER_ID:'folder',P22_DRIVE_PROBE_TECHNICAL_ID:'parent'};
 for(const badOrigin of ['http://drive.example.test','https://drive.example.test/path','https://a@drive.example.test']){
  await assert.rejects(start({...flags,P22_DRIVE_ORIGIN:badOrigin}),{code:'DRIVE_SETUP_ORIGIN_REQUIRED'});
 }
 const reservation=createServer();
 reservation.listen(0,'127.0.0.1');
 await once(reservation,'listening');
 const port=reservation.address().port;
 await new Promise(resolve=>reservation.close(resolve));
 const configured='https://drive.example.test';
 const server=await start({...flags,PORT:String(port),P22_DRIVE_ORIGIN:configured});
 await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close();});
 const url='http://127.0.0.1:'+port+path+'/start';
 const post=origin=>fetch(url,{method:'POST',headers:{origin},redirect:'manual'});
 assert.equal((await post(origin)).status,403);
 const result=await post(configured);
 assert.equal(result.status,303);
 assert.equal(new URL(result.headers.get('location')).searchParams.get('redirect_uri'),configured+path+'/callback');
});
