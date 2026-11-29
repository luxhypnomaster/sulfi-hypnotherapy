import {fail, seal, unseal} from '../core/security.mjs';

const prefix = 'p22:staging:client-public:catalog-head:';
const keyFor = revision => prefix + String(revision).padStart(16, '0');
const decoder = new TextDecoder();

function validate(head) {
  if (!head || Object.keys(head).length !== 6 ||
      head.scope !== 'client:public' || head.schemaVersion !== 1 ||
      !Number.isSafeInteger(head.catalogRevision) || head.catalogRevision < 1 ||
      !/^[a-f0-9]{64}$/.test(head.snapshotHash ?? '') ||
      head.snapshotId !== 'sha256-' + head.snapshotHash ||
      typeof head.createdAt !== 'string' || !Number.isFinite(Date.parse(head.createdAt))) {
    fail('PROJECTION_UNAVAILABLE');
  }
  return head;
}

export class VersionedPublicHead {
  constructor(binding, signingKey) {
    if (!Buffer.isBuffer(signingKey) || signingKey.length < 32) fail('SECRET_REQUIRED');
    this.binding = binding;
    this.signingKey = signingKey;
  }

  // The caller must serialize publication from the committed SQL intent.
  // Reading before writing does not provide CAS.
  async write(head) {
    validate(head);
    const ordered = Object.fromEntries(Object.keys(head).sort().map(field => [field, head[field]]));
    const key = keyFor(head.catalogRevision);
    const bytes = JSON.stringify(seal({key, head: ordered}, this.signingKey));
    const prior = await this.binding.get(key);
    if (prior && decoder.decode(prior) !== bytes) fail('VERSION_CONFLICT', 409);
    if (!prior) await this.binding.set(key, bytes);
    const readback = await this.binding.get(key);
    if (!readback || decoder.decode(readback) !== bytes) fail('PROJECTION_UNAVAILABLE');
  }

  async readVisible() {
    try {
      let cursor;
      const cursors = new Set();
      const keys = new Set();
      for (let pageNumber = 0; pageNumber < 8; pageNumber++) {
        const page = await this.binding.list({prefix, limit: 4, ...(cursor ? {cursor} : {})});
        if (!page || !Array.isArray(page.keys) || page.keys.length > 4 ||
            (page.cursor != null && typeof page.cursor !== 'string')) fail('PROJECTION_UNAVAILABLE');
        for (const key of page.keys) {
          if (typeof key !== 'string' || !key.startsWith(prefix) ||
              !/^\d{16}$/.test(key.slice(prefix.length)) || keys.has(key)) fail('PROJECTION_UNAVAILABLE');
          keys.add(key);
        }
        cursor = page.cursor;
        if (!cursor) break;
        if (pageNumber === 7 || cursors.has(cursor)) fail('PROJECTION_UNAVAILABLE');
        cursors.add(cursor);
      }

      let maximum = null;
      for (const key of keys) {
        const raw = await this.binding.get(key);
        if (!raw || raw.byteLength > 2048) fail('PROJECTION_UNAVAILABLE');
        const record = unseal(JSON.parse(decoder.decode(raw)), this.signingKey);
        const head = validate(record.head);
        if (record.key !== key || keyFor(head.catalogRevision) !== key) fail('PROJECTION_UNAVAILABLE');
        if (maximum === null || maximum.catalogRevision < head.catalogRevision) maximum = head;
      }
      return maximum;
    } catch {
      fail('PROJECTION_UNAVAILABLE');
    }
  }
}
