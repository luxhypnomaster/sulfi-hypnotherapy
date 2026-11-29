import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import test from 'node:test';
import {handler} from '../compute.mjs';
import {VersionedPublicHead} from '../adapters/versioned_head.mjs';
import {fixture} from './support.mjs';

test('HTTP SQL HEAD and snapshot enforce current authority and reject obsolete IDs', async t => {
  const data = await fixture();
  const server = createServer(handler({
    repository: data.repo, identityKey: data.identityKey, sessionKey: data.key,
    enabled: true, clock: data.clock,
  }));
  t.after(async () => {
    server.close();
    await data.close();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const scope = 'client:public';
  const post = async (path, body, token = data.token()) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/_staging/catalog/' + path, {
      method: 'POST', headers: {Authorization: 'Bearer ' + token}, body: JSON.stringify(body),
    });
    return [response.status, await response.json()];
  };
  assert.equal((await post('sql-head', {scope}, 'bad'))[0], 401);
  assert.equal((await post('sql-head', {scope}))[0], 404);
  assert.equal((await post('sql-head', {scope: 'master:public'}))[0], 403);
  await data.owner();
  const publish = (requestId, snapshot, expectedRevision) =>
    data.repo.publish(data.claims(data.session), {requestId, snapshot, expectedRevision});
  const first = await publish('first', data.snapshot(), 0);
  assert.deepEqual(await post('sql-head', {scope}), [200, {source: 'authoritative-sql', head: first}]);
  assert.equal((await post('snapshot', {scope, snapshotId: first.snapshotId}))[0], 200);
  await publish('second', data.snapshot(2, 'Updated synthetic'), 1);
  assert.equal((await post('snapshot', {scope, snapshotId: first.snapshotId}))[0], 409);
  await data.repo.revoke(data.session.sid);
  assert.equal((await post('sql-head', {scope}))[0], 403);
});

test('versioned binding uses no TTL, verifies retries and rejects incomplete listing', async () => {
  const entries = new Map();
  const binding = {
    async get(key) { return entries.get(key) ?? null; },
    async set(key, bytes, ...options) {
      assert.deepEqual(options, []);
      entries.set(key, Buffer.from(bytes));
    },
    async list({prefix, cursor}) {
      const keys = [...entries.keys()].filter(key => key.startsWith(prefix));
      return cursor ? {keys: keys.slice(1)} : {keys: keys.slice(0, 1), cursor: keys.length > 1 ? 'next' : null};
    },
  };
  const project = new VersionedPublicHead(binding, Buffer.alloc(32, 1));
  const head = catalogRevision => ({
    scope: 'client:public', schemaVersion: 1, catalogRevision,
    snapshotHash: 'a'.repeat(64), snapshotId: 'sha256-' + 'a'.repeat(64),
    createdAt: '2026-11-29T00:00:00Z',
  });
  await project.write(head(10));
  await project.write(head(2));
  await project.write(head(10));
  assert.deepEqual(await project.readVisible(), head(10));
  await assert.rejects(project.write({...head(10), createdAt: '2026-11-29T01:00:00Z'}), {code: 'VERSION_CONFLICT'});
  await assert.rejects(project.write({...head(11), scope: 'private'}), {code: 'PROJECTION_UNAVAILABLE'});
  binding.list = async () => ({keys: [], cursor: 'repeated'});
  await assert.rejects(project.readVisible(), {code: 'PROJECTION_UNAVAILABLE'});
  assert.equal(entries.size, 2);
});

test('projection coalesces pending SQL HEAD and an old delivery leaves newer intent pending', async t => {
  const data = await fixture();
  t.after(() => data.close());
  await data.owner();
  const publish = revision => data.repo.publish(data.claims(data.session), {
    requestId: 'p' + revision, snapshot: data.snapshot(revision, 'Synthetic ' + revision),
    expectedRevision: revision - 1,
  });
  await publish(1);
  await publish(2);
  const writes = [];
  const projection = {
    async write(head) {
      writes.push(head.catalogRevision);
      if (head.catalogRevision === 2) {
        await publish(3);
        throw Error('controlled interruption');
      }
    },
  };
  const {projectLatestPublicHead} = await import('../core/versioned_publisher.mjs');
  const sync = () => projectLatestPublicHead({repository: data.repo, projection});
  await assert.rejects(sync(), /controlled interruption/);
  assert.equal((await data.repo.pendingPublicHead()).version, 3);
  // Simulate valid late ack of the previous revision following a recovery readback.
  await data.repo.acknowledgePublicHead(2);
  assert.equal((await data.repo.pendingPublicHead()).version, 3);
  assert.deepEqual(await sync(), {deliveredRevision: 3});
  assert.deepEqual(await sync(), {deliveredRevision: null});
  assert.deepEqual(writes, [2, 3]);
  const pending = await data.repo.pending(16);
  assert.ok(pending.some(row => row.key.startsWith('session:')));
});
