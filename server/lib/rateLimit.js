function clientKey(request) {
  return String(request.ip || request.socket?.remoteAddress || 'local').replace(/^::ffff:/, '');
}

export function createRateLimiter({ windowMs = 60_000, max = 120, keyGenerator = clientKey, skip = () => false } = {}) {
  const buckets = new Map();
  let lastCleanup = 0;
  return (request, response, next) => {
    if (skip(request)) { next(); return; }
    const now = Date.now();
    if (now - lastCleanup > windowMs) {
      for (const [key, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(key);
      lastCleanup = now;
    }
    const key = keyGenerator(request);
    const bucket = buckets.get(key);
    const current = bucket && bucket.resetAt > now ? bucket : { count: 0, resetAt: now + windowMs };
    current.count += 1;
    buckets.set(key, current);
    response.setHeader('x-ratelimit-limit', String(max));
    response.setHeader('x-ratelimit-remaining', String(Math.max(0, max - current.count)));
    response.setHeader('x-ratelimit-reset', String(Math.ceil(current.resetAt / 1000)));
    if (current.count > max) {
      response.setHeader('retry-after', String(Math.max(1, Math.ceil((current.resetAt - now) / 1000))));
      response.status(429).json({ ok: false, error: { code: 'RATE_LIMITED', message: '请求过于频繁，请稍后重试' } });
      return;
    }
    next();
  };
}
