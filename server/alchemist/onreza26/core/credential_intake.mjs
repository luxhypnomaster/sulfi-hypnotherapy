import {createHash, timingSafeEqual} from 'node:crypto';

export const intakePath = '/_staging/drive-credentials';
const capability = /^[A-Za-z0-9_-]{43}$/;
const digest = /^[a-f0-9]{64}$/;
const binary = /^[A-Za-z0-9_-]+$/;
const maxBody = 24 * 1024;

const browser = String.raw`
const form = document.querySelector('form');
const message = document.querySelector('#message');
let access = location.hash.slice(1);
function request(suffix, method, body) {
  return fetch(location.pathname + suffix, {
    method, cache: 'no-store', credentials: 'omit', redirect: 'error',
    headers: {Authorization: 'Bearer ' + access, 'Content-Type': 'application/json'}, body,
  });
}
const pack = value => btoa(String.fromCharCode(...new Uint8Array(value)))
  .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const unpack = value => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), x => x.charCodeAt(0));
let key;
async function open() {
  if (!/^[A-Za-z0-9_-]{43}$/.test(access) || !window.crypto?.subtle) throw Error();
  const response = await request('/challenge', 'GET');
  if (!response.ok) throw Error();
  const data = await response.json();
  key = await crypto.subtle.importKey('spki', unpack(data.key), {name: 'RSA-OAEP', hash: 'SHA-256'}, false, ['encrypt']);
  form.hidden = false;
  message.textContent = 'Выберите скачанный из Google Cloud файл Web OAuth JSON и введите ключ Google Picker.';
}
history.replaceState(null, '', location.pathname);
open().catch(() => { message.textContent = 'Допуск недействителен, уже использован или истёк.'; });
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!key) return;
  const file = form.elements.oauth.files[0];
  const picker = form.elements.picker.value.trim();
  if (!file || file.size < 20 || file.size > 12000 || !/^AIza[A-Za-z0-9_-]{35}$/.test(picker)) {
    message.textContent = 'Проверьте размер OAuth JSON и формат ключа Google Picker.';
    return;
  }
  form.elements.send.disabled = true;
  message.textContent = 'Шифрую и передаю реквизиты…';
  try {
    const web = JSON.parse(await file.text()).web;
    if (web?.project_id !== 'sulfi-p22-drive' ||
        !/^48133443133-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(web.client_id) ||
        !/^GOCSPX-[A-Za-z0-9_-]{16,128}$/.test(web.client_secret) ||
        JSON.stringify(web.redirect_uris) !== JSON.stringify([location.origin + '/_staging/drive-oauth/callback']) ||
        (web.javascript_origins !== undefined &&
         JSON.stringify(web.javascript_origins) !== JSON.stringify([]) &&
         JSON.stringify(web.javascript_origins) !== JSON.stringify([location.origin]))) {
      message.textContent = 'JSON не соответствует Web-клиенту Sulfi P22 Drive. Проверьте проект и адрес возврата.';
      return;
    }
    const aes = await crypto.subtle.generateKey({name: 'AES-GCM', length: 256}, true, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const boxed = await crypto.subtle.encrypt({name: 'RSA-OAEP'}, key, await crypto.subtle.exportKey('raw', aes));
    const sealed = await crypto.subtle.encrypt(
      {name: 'AES-GCM', iv}, aes, new TextEncoder().encode(JSON.stringify({web, picker})),
    );
    const response = await request('/submit', 'POST', JSON.stringify({
      boxed: pack(boxed), iv: pack(iv), sealed: pack(sealed),
    }));
    if (response.status !== 202) throw Error();
    form.hidden = true;
    form.reset();
    access = undefined;
    key = undefined;
    message.textContent = 'Реквизиты переданы зашифрованными. После проверки импорта результат появится в чате. Эту вкладку можно закрыть.';
  } catch {
    message.textContent = 'Не удалось подтвердить передачу. Если допуск уже использован, дождитесь проверки импорта.';
  } finally {
    form.elements.send.disabled = false;
  }
});
`;

const scriptHash = createHash('sha256').update(browser).digest('base64');
const page = `<!doctype html><html lang="ru"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Сульфи P22 — реквизиты Google</title><main>
<h1>Реквизиты Google для Сульфи P22</h1>
<p id="message" role="status">Проверяю одноразовый допуск…</p>
<form hidden autocomplete="off">
<p><label>Web OAuth JSON <input type="file" name="oauth" accept=".json,application/json" required></label></p>
<p><label>Google Picker API key <input type="password" name="picker" maxlength="39" autocomplete="off" required></label></p>
<button type="submit" name="send">Зашифровать и передать</button>
</form></main><script>${browser}</script></html>`;

export function credentialIntake(config, origin, clock = Date.now) {
  const {owner, operator, key, until} = config;
  const matches = (request, expected) => {
    const value = request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    return value && capability.test(value) &&
      timingSafeEqual(createHash('sha256').update(value).digest(), Buffer.from(expected, 'hex'));
  };
  if (!digest.test(owner) || !digest.test(operator) || owner === operator ||
      !binary.test(key) || key.length < 380 || key.length > 700 ||
      !Number.isSafeInteger(until) || until <= clock() || until > clock() + 30 * 60_000) return null;
  let pending = null;
  let closed = false;
  function close() {
    pending = null;
    closed = true;
    clearTimeout(expiry);
  }
  const expiry = setTimeout(close, until - clock());
  expiry.unref();

  return async (req, res) => {
    const path = req.url;
    if (![intakePath, ...['challenge', 'submit', 'take', 'finish'].map(s => intakePath + '/' + s)].includes(path)) return false;
    function reply(status, value, html = false) {
      res.writeHead(status, {
        'Content-Type': html ? 'text/html; charset=utf-8' : 'application/json',
        'Cache-Control': 'no-store, max-age=0', 'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'X-Robots-Tag': 'noindex, nofollow',
        'Content-Security-Policy': `default-src 'none'; script-src 'sha256-${scriptHash}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      });
      res.end(html ? value : JSON.stringify(value));
      return true;
    }
    const unavailable = () => reply(404, {error: 'NOT_FOUND'});
    if (closed || clock() >= until) {
      close();
      return unavailable();
    }
    if (path === intakePath && req.method === 'GET' && !pending) return reply(200, page, true);
    if (path.endsWith('/take') || path.endsWith('/finish')) {
      if (!matches(req, operator) || req.method !== 'POST') return unavailable();
      if (path.endsWith('/take')) return reply(pending ? 200 : 204, pending);
      close();
      return reply(200, {status: 'closed'});
    }
    if (pending || !matches(req, owner)) return unavailable();
    if (path.endsWith('/challenge') && req.method === 'GET') return reply(200, {key});
    if (!path.endsWith('/submit') || req.method !== 'POST' ||
        req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return unavailable();
    const length = Number(req.headers['content-length']);
    if (!Number.isSafeInteger(length) || length <= 0 || length > maxBody) return reply(413, {error: 'INVALID_SIZE'});
    let input;
    try {
      let size = 0;
      const bytes = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > length) return reply(413, {error: 'INVALID_SIZE'});
        bytes.push(chunk);
      }
      const value = JSON.parse(Buffer.concat(bytes).toString('utf8'));
      if (!value || Object.keys(value).length !== 3 ||
          ![value.boxed, value.iv, value.sealed].every(v => typeof v === 'string' && binary.test(v)) ||
          value.boxed.length !== 512 || value.iv.length !== 16 || value.sealed.length < 23) throw Error();
      input = value;
    } catch {
      return reply(422, {error: 'INVALID_ENVELOPE'});
    }
    if (closed || pending || clock() >= until) return unavailable();
    pending = input;
    return reply(202, {status: 'received'});
  };
}
