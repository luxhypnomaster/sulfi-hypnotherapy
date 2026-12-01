import {createHash,createCipheriv,createDecipheriv,randomBytes,timingSafeEqual} from 'node:crypto';
import {fail} from './security.mjs';

export const driveSetupPath = '/_staging/drive-oauth';
// Absolute expiry is configured by the operator; restart never renews it.
export const driveBootstrapWindowMs = 3 * 60 * 60_000;
const cookieName = '__Host-p22-drive';
const attemptMs = 10 * 60_000;
const hash = value => createHash('sha256').update(value).digest();
const random = () => randomBytes(32).toString('base64url');
const same = (a,b) => typeof a === 'string' && typeof b === 'string' && timingSafeEqual(hash(a),hash(b));
const js = value => JSON.stringify(value).replace(/</g,'\\u003c');

async function form(req) {
 if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
  fail('DRIVE_SETUP_BAD_FORM',415);
 }
 const parts = [];
 let size = 0;
 for await (const chunk of req) {
  size += chunk.length;
  if (size > 2048) fail('DRIVE_SETUP_BAD_FORM',413);
  parts.push(chunk);
 }
 return new URLSearchParams(Buffer.concat(parts).toString('utf8'));
}

export function driveOAuthBootstrap({
 origin, until, appId, pickerKey, folderId, google, vault, rotationExpected=null, verifyRotatedGrant, clock=Date.now,
}) {
 const target = new URL(origin);
 if (target.origin!==origin || target.protocol!=='https:' ||
     !/^[0-9]+$/.test(appId ?? '') || !/^[A-Za-z0-9_-]{20,100}$/.test(pickerKey ?? '') ||
     !/^[A-Za-z0-9_-]{1,180}$/.test(folderId ?? '') ||
     (rotationExpected!==null && (!/^[a-f0-9]{64}$/.test(rotationExpected) ||
       typeof verifyRotatedGrant!=='function')) ||
     !Number.isSafeInteger(until) || until <= clock() || until > clock()+driveBootstrapWindowMs) {
  fail('DRIVE_SETUP_CONFIG_REQUIRED');
 }
 const stateKey = randomBytes(32);
 const aad = Buffer.from('p22-drive-bootstrap:'+origin);
 function seal(value) {
  const iv = randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',stateKey,iv);
  cipher.setAAD(aad);
  const body=Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64url');
 }
 function unseal(value) {
  try {
   if (typeof value!=='string' || value.length>512) return null;
   const blob=Buffer.from(value,'base64url');
   const cipher=createDecipheriv('aes-256-gcm',stateKey,blob.subarray(0,12));
   cipher.setAAD(aad);
   cipher.setAuthTag(blob.subarray(12,28));
   return JSON.parse(Buffer.concat([cipher.update(blob.subarray(28)),cipher.final()]).toString('utf8'));
  } catch { return null; }
 }
 let attempt, rotationResult, checking = false;
 const clear = active => {
  if (attempt === active) attempt = undefined;
 };
 return async function setup(req,res) {
  const path = new URL(req.url,origin);
  if (path.origin !== origin ||
      ![driveSetupPath,driveSetupPath+'/',driveSetupPath+'/start',driveSetupPath+'/callback',driveSetupPath+'/finish'].includes(path.pathname)) return false;
  const nonce = random();
  const status = (code,title,content='',cookie,referrerPolicy='no-referrer',formAction="'self'") => {
   const headers = {
    'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
    'Referrer-Policy':referrerPolicy,'X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':"default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action "+formAction+"; "+
     "script-src 'nonce-"+nonce+"' https://apis.google.com https://www.gstatic.com; "+
     "style-src 'unsafe-inline'; frame-src https://docs.google.com https://drive.google.com; connect-src 'self' https://www.googleapis.com https://apis.google.com",
   };
   if (cookie) headers['Set-Cookie']=cookie;
   res.writeHead(code,headers);
   res.end('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>P22 Drive</title><main><h1>'+title+'</h1>'+content+'</main></html>');
  };
  const cookie = (id,maxAge) => cookieName+'='+id+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age='+maxAge;
  const browserId = () => req.headers.cookie?.split(';').map(v=>v.trim())
   .find(v=>v.startsWith(cookieName+'='))?.slice(cookieName.length+1);
  try {
   if (rotationResult || clock()>=until) {
    attempt = undefined;
    return status(410,'Окно настройки закрыто',rotationResult ? '<p>'+rotationResult+'</p>' : '') ?? true;
   }
   if (attempt && clock()>=attempt.expires) attempt = undefined;
   if (req.method==='GET' && (path.pathname===driveSetupPath || path.pathname===driveSetupPath+'/')) {
    // Chromium sends Origin: null for a form navigation under no-referrer.
    // Retain the origin for this same-origin POST only.
    return status(200,'Подключение Google Drive',
     '<form action="'+driveSetupPath+'/start" method="post"><button>Продолжить в Google</button></form>',
     undefined,'same-origin',"'self' https://accounts.google.com") ?? true;
   }
   if (req.method==='POST' && req.headers.origin!==origin) fail('DRIVE_SETUP_ORIGIN',403);
   if (req.method==='POST' && path.pathname===driveSetupPath+'/start' && !path.search) {
    if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0)!==0) {
     fail('DRIVE_SETUP_BAD_FORM',422);
    }
    const state=random(), verifier=random();
    const expires=Math.min(until,clock()+attemptMs);
    res.writeHead(303,{
     Location:google.authorize(state,hash(verifier).toString('base64url')),
     'Set-Cookie':cookie(seal({state,verifier,expires}),600),
     'Cache-Control':'no-store','Referrer-Policy':'no-referrer',
    });
    res.end();
    return true;
   }
   if (req.method==='GET' && path.pathname===driveSetupPath+'/callback') {
    const pending=unseal(browserId());
    const states=path.searchParams.getAll('state'),codes=path.searchParams.getAll('code');
    if (!pending || pending.expires<=clock() ||
        states.length!==1 || !same(states[0],pending.state)) fail('DRIVE_SETUP_STATE',403);
    if (codes.length!==1 || !codes[0] || codes[0].length>2048) {
     fail('DRIVE_SETUP_CODE_REQUIRED',422);
    }
    if (attempt || checking) fail('DRIVE_SETUP_BUSY',409);
    checking=true;
    let active;
    try {
     const grant=await google.exchange(codes[0],pending.verifier);
     if (clock()>=pending.expires) fail('DRIVE_SETUP_EXPIRED',410);
     if (rotationExpected) await vault.checkRotation(grant.ownerPermissionId,rotationExpected);
     else if (await vault.load()) fail('DRIVE_VAULT_ALREADY_CONFIGURED',409);
     if (clock()>=pending.expires) fail('DRIVE_SETUP_EXPIRED',410);
     active={id:random(),grant,expires:pending.expires};
     attempt=active;
     setTimeout(() => clear(active), active.expires-clock()).unref();
    } finally { checking=false; }
    const page = '<p>Выберите существующую папку 90_Техническое / temp.</p>'+
     '<button id="pick" disabled>Выбрать папку на Google Диске</button><p id="result" role="status"></p>'+
     '<script nonce="'+nonce+'">'+
     'history.replaceState(null,"",'+js(driveSetupPath+'/callback')+');'+
     'const pick=document.getElementById("pick"); const result=document.getElementById("result");'+
     'window.enablePicker=()=>gapi.load("picker",()=>{pick.disabled=false;});'+
     'pick.onclick=()=>{const view=new google.picker.DocsView(google.picker.ViewId.FOLDERS)'+
     '.setIncludeFolders(true).setSelectFolderEnabled(true);'+
     'new google.picker.PickerBuilder().setLocale("ru").setOrigin(location.origin)'+
     '.setAppId('+js(appId)+').setDeveloperKey('+js(pickerKey)+').setOAuthToken('+js(active.grant.accessToken)+')'+
     '.addView(view).setCallback(async data=>{if(data.action!==google.picker.Action.PICKED)return;'+
     'const id=data.docs?.[0]?.id;if(id!=='+js(folderId)+'){result.textContent="Выберите папку temp внутри 90_Техническое.";return;}'+
     'const f=document.createElement("form");f.method="post";f.action='+js(driveSetupPath+'/finish')+';'+
     'const i=document.createElement("input");i.name="folderId";i.value=id;i.type="hidden";f.append(i);document.body.append(f);f.submit();'+
     '}).build().setVisible(true);};</script>'+
     '<script nonce="'+nonce+'" src="https://apis.google.com/js/api.js?onload=enablePicker" async></script>';
    return status(200,'Выберите папку',page,cookie(active.id,600),'origin') ?? true;
   }
   if (!attempt || !same(browserId(),attempt.id)) fail('DRIVE_SETUP_SESSION_REQUIRED',403);
   if (req.method==='POST' && path.pathname===driveSetupPath+'/finish' && !path.search) {
    const active = attempt;
    const selection = await form(req);
    if (attempt!==active || clock()>=active.expires) fail('DRIVE_SETUP_EXPIRED',410);
    if (selection.getAll('folderId').length!==1 || selection.get('folderId')!==folderId) fail('DRIVE_FOLDER_SCOPE',403);
    if (!active.grant || active.saving) fail('DRIVE_SETUP_SESSION_REQUIRED',403);
    active.saving=true;
    try {
     const ownerPermissionId=await google.verifyFolder(active.grant.accessToken,active.grant.ownerPermissionId);
     if (clock()>=active.expires) fail('DRIVE_SETUP_EXPIRED',410);
     const grant={ownerPermissionId,refreshToken:active.grant.refreshToken};
     if (rotationExpected) await vault.replace(grant,rotationExpected);
     else await vault.save(grant);
    } catch (error) {
     active.saving=false;
     throw error;
    }
    attempt=undefined;
    if (rotationExpected) {
     // Suppress further authorization even if readback fails after the SQL commit.
     rotationResult='DRIVE_ROTATION_VERIFYING';
     try {
      await verifyRotatedGrant();
      rotationResult='DRIVE_ROTATION_VERIFIED';
     } catch (error) {
      rotationResult=error?.code==='DRIVE_AUTH_REQUIRED' ? 'DRIVE_ROTATION_SAVED_REFRESH_FAILED' :
       'DRIVE_ROTATION_SAVED_READBACK_FAILED';
      fail(rotationResult,503);
     }
    }
    return status(200,'P22 Drive подключён','<p>Папка, владелец и разрешение проверены. Окно можно закрыть.</p>',cookie('',0)) ?? true;
   }
   return status(405,'Действие недоступно') ?? true;
  } catch (error) {
   const code=/^[A-Z][A-Z_]{2,64}$/.test(error?.code ?? '') ? error.code : 'DRIVE_SETUP_UNAVAILABLE';
   const http=Number.isInteger(error?.status) && error.status>=400 && error.status<=599 ? error.status : 503;
   return status(http,'Настройка не завершена','<p>'+code+'</p>') ?? true;
  }
 };
}
