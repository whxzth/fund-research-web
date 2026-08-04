import { getDatabase } from '../data/database.js';

export class TtlCache {
  constructor({ ttlMs = 15 * 60_000, maxEntries = 100, namespace = '', filename } = {}) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.namespace = String(namespace || '').trim();
    this.filename = filename;
    this.values = new Map();
    this.inflight = new Map();
    this.hits = 0;
    this.misses = 0;
    this.persistentHits = 0;
  }

  get(key) {
    const cacheKey = String(key);
    let entry = this.values.get(cacheKey);
    if (!entry && this.namespace) {
      const row = getDatabase(this.filename).prepare(
        'SELECT value_json AS valueJson, expires_at AS expiresAt FROM cache_entries WHERE namespace = ? AND cache_key = ?',
      ).get(this.namespace, cacheKey);
      if (row) {
        try {
          entry = { value: JSON.parse(row.valueJson), expiresAt: Number(row.expiresAt) };
          this.values.set(cacheKey, entry);
          this.persistentHits += 1;
        } catch {
          getDatabase(this.filename)
            .prepare('DELETE FROM cache_entries WHERE namespace = ? AND cache_key = ?')
            .run(this.namespace, cacheKey);
        }
      }
    }
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.values.delete(cacheKey);
      if (this.namespace) {
        getDatabase(this.filename)
          .prepare('DELETE FROM cache_entries WHERE namespace = ? AND cache_key = ?')
          .run(this.namespace, cacheKey);
      }
      return undefined;
    }
    // Map insertion order doubles as a small LRU queue.
    this.values.delete(cacheKey);
    this.values.set(cacheKey, entry);
    return entry.value;
  }

  set(key, value, ttlMs = this.ttlMs) {
    const cacheKey = String(key);
    const expiresAt = Date.now() + ttlMs;
    this.values.delete(cacheKey);
    this.values.set(cacheKey, { value, expiresAt });
    while (this.values.size > this.maxEntries) {
      this.values.delete(this.values.keys().next().value);
    }

    if (this.namespace) {
      const valueJson = JSON.stringify(value);
      if (valueJson !== undefined) {
        const database = getDatabase(this.filename);
        database.prepare(
          'INSERT INTO cache_entries(namespace, cache_key, value_json, expires_at, updated_at) ' +
          'VALUES (?, ?, ?, ?, ?) ' +
          'ON CONFLICT(namespace, cache_key) DO UPDATE SET ' +
          'value_json = excluded.value_json, expires_at = excluded.expires_at, updated_at = excluded.updated_at',
        ).run(this.namespace, cacheKey, valueJson, expiresAt, new Date().toISOString());
        database.prepare(
          'DELETE FROM cache_entries WHERE namespace = ? AND cache_key NOT IN (' +
          'SELECT cache_key FROM cache_entries WHERE namespace = ? ORDER BY updated_at DESC LIMIT ?)',
        ).run(this.namespace, this.namespace, this.maxEntries);
      }
    }
    return value;
  }

  async getOrLoad(key, loader, ttlMs = this.ttlMs) {
    const cacheKey = String(key);
    const cached = this.get(cacheKey);
    if (cached !== undefined) {
      this.hits += 1;
      return cached;
    }
    this.misses += 1;
    if (this.inflight.has(cacheKey)) return this.inflight.get(cacheKey);

    const pending = Promise.resolve()
      .then(loader)
      .then((value) => this.set(cacheKey, value, ttlMs))
      .finally(() => this.inflight.delete(cacheKey));
    this.inflight.set(cacheKey, pending);
    return pending;
  }

  clear() {
    this.values.clear();
    if (this.namespace) {
      getDatabase(this.filename)
        .prepare('DELETE FROM cache_entries WHERE namespace = ?')
        .run(this.namespace);
    }
  }

  snapshot() {
    return {
      namespace: this.namespace || null,
      persistent: Boolean(this.namespace),
      entries: this.values.size,
      inflight: this.inflight.size,
      hits: this.hits,
      persistentHits: this.persistentHits,
      misses: this.misses,
      hitRate: this.hits + this.misses ? this.hits / (this.hits + this.misses) : null,
    };
  }
}