import assert from 'node:assert/strict';
import {createHash, generateKeyPairSync, randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import test from 'node:test';
import {credentialIntake, intakePath} from '../core/credential_intake.mjs';

test('separate capabilities, HTTPS-origin check, single accepted payload, and close', async t => {
  const owner = randomBytes(32).toString('base64url');
  const operator = randomBytes(32).toString('base64url');
  const hash = value => createHash('sha256').update(value).digest('hex');
  const {publicKey} = generateKeyPairSync('rsa', {modulusLength: 3072});
  const key = publicKey.export({type: 'spki', format: 'der'}).toString('base64url');
  const origin = 'https://staging.example';
  let now = Date.now();
  const config = {owner: hash(owner), operator: hash(operator), key, until: now + 60_000};
  assert.equal(credentialIntake({...config, until: now}, origin, () => now), null);
  const intake = credentialIntake(config, origin, () => now);
  const server = createServer((req, res) => intake(req, res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const request = (path, bearer, {method = 'GET', body, source = origin} = {}) =>
    fetch(`http://127.0.0.1:${server.address().port}${intakePath}${path}`, {
      method, headers: {...(bearer ? {Authorization: 'Bearer ' + bearer} : {}),
        ...(body ? {Origin: source, 'Content-Type': 'application/json'} : {})},
      body: body && JSON.stringify(body),
    });
  const page = await request('');
  assert.equal(page.status, 200);
  const script = (await page.text()).match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.ok(page.headers.get('Content-Security-Policy').includes(createHash('sha256').update(script).digest('base64')));
  assert.equal(page.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal((await request('/challenge', operator)).status, 404);
  assert.equal((await request('/challenge')).status, 404);
  assert.deepEqual(await (await request('/challenge', owner)).json(), {key});
  const envelope = {boxed: 'a'.repeat(512), iv: 'b'.repeat(16), sealed: 'c'.repeat(32)};
  assert.equal((await request('/submit', owner, {method: 'POST', body: envelope, source: 'https://other.example'})).status, 404);
  assert.equal((await request('/submit', owner, {method: 'POST', body: {...envelope, sealed: 'x'.repeat(25000)}})).status, 413);
  const sent = await Promise.all([1, 2].map(() => request('/submit', owner, {method: 'POST', body: envelope})));
  assert.deepEqual(sent.map(r => r.status).sort(), [202, 404]);
  assert.equal((await request('/challenge', owner)).status, 404);
  assert.equal((await request('/take', owner, {method: 'POST'})).status, 404);
  assert.deepEqual(await (await request('/take', operator, {method: 'POST'})).json(), envelope);
  assert.equal((await request('/finish', operator, {method: 'POST'})).status, 200);
  assert.equal((await request('/take', operator, {method: 'POST'})).status, 404);
  assert.equal((await request('')).status, 404);
  now = config.until;
  assert.equal((await request('')).status, 404);
});
