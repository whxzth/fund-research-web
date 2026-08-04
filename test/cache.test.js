import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDatabase } from '../server/data/database.js';
import { TtlCache } from '../server/lib/cache.js';

const filename = path.join(os.tmpdir(), 'fund-research-cache-' + process.pid + '-' + Date.now() + '.sqlite');

after(() => {
  closeDatabase();
  for (const suffix of ['', '-shm', '-wal']) rmSync(filename + suffix, { force: true });
});

test('namespaced cache survives database reconnects', () => {
  const first = new TtlCache({ namespace: 'test-nav', filename, ttlMs: 60_000 });
  first.set('017437', { nav: 1.2345 });
  closeDatabase();

  const second = new TtlCache({ namespace: 'test-nav', filename, ttlMs: 60_000 });
  assert.deepEqual(second.get('017437'), { nav: 1.2345 });
  assert.equal(second.snapshot().persistentHits, 1);
});

test('expired persistent entries are evicted', () => {
  const cache = new TtlCache({ namespace: 'test-expiry', filename });
  cache.set('expired', { stale: true }, -1);
  closeDatabase();

  const reopened = new TtlCache({ namespace: 'test-expiry', filename });
  assert.equal(reopened.get('expired'), undefined);
});

test('clear removes both memory and persistent entries', () => {
  const cache = new TtlCache({ namespace: 'test-clear', filename });
  cache.set('key', 'value');
  cache.clear();
  closeDatabase();

  const reopened = new TtlCache({ namespace: 'test-clear', filename });
  assert.equal(reopened.get('key'), undefined);
});