import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createApiRouter } from './routes/api.js';
import { AppError, badRequest, errorMiddleware, notFound } from './lib/errors.js';
import { createRateLimiter } from './lib/rateLimit.js';
import { createLogger } from './lib/logger.js';

const serverDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(serverDirectory, '..');
const configuredAccessToken = process.env.FUND_RESEARCH_ACCESS_TOKEN || randomBytes(32).toString('hex');

function localHost(request) {
  const hostname = String(request.hostname || '').toLowerCase();
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1';
}

function sameLocalOrigin(request) {
  const origin = request.get('origin');
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1');
  } catch {
    return false;
  }
}

function tokenMatches(value) {
  if (!value) return false;
  const expected = Buffer.from(configuredAccessToken);
  const received = Buffer.from(String(value));
  return expected.length === received.length && timingSafeEqual(expected, received);
}

function sensitiveApiRequest(request) {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return true;
  const pathName = request.path || '';
  return pathName === '/session'
    || pathName.startsWith('/portfolio')
    || pathName.startsWith('/performance')
    || pathName.startsWith('/crawler')
    || pathName.startsWith('/monitor');
}

function requireLocalSession(request, response, next) {
  if (!localHost(request)) {
    response.status(403).json({ ok: false, error: { code: 'LOCAL_HOST_REQUIRED', message: 'Local host is required' } });
    return;
  }
  if (!sameLocalOrigin(request) || request.get('sec-fetch-site') === 'cross-site') {
    response.status(403).json({ ok: false, error: { code: 'CROSS_SITE_BLOCKED', message: 'Cross-site requests are blocked' } });
    return;
  }
  if (!sensitiveApiRequest(request)) {
    next();
    return;
  }
  if (!tokenMatches(request.get('x-fund-research-token'))) {
    response.status(401).json({ ok: false, error: { code: 'SESSION_REQUIRED', message: 'A local research session is required' } });
    return;
  }
  next();
}

export function createApp({ vite = null, production = false, distDirectory = path.join(projectDirectory, 'dist'), apiOptions = {} } = {}) {
  const app = express();
  const logger = createLogger();
  app.disable('x-powered-by');
  app.set('trust proxy', false);

  app.use((request, response, next) => {
    request.id = randomUUID();
    response.setHeader('x-request-id', request.id);
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    response.setHeader('x-frame-options', 'DENY');
    response.setHeader('cross-origin-opener-policy', 'same-origin');
    response.setHeader('content-security-policy', "default-src 'self'; base-uri 'self'; frame-ancestors 'none'; object-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self';");
    const startedAt = Date.now();
    response.once('finish', () => logger.info('http.request', { requestId: request.id, method: request.method, path: request.path, status: response.statusCode, durationMs: Date.now() - startedAt }));
    next();
  });
  app.use(express.json({ limit: '512kb', type: ['application/json', 'application/*+json'] }));
  app.use('/api', createRateLimiter({ windowMs: 60_000, max: 120 }));
  app.use('/api', createRateLimiter({ windowMs: 60_000, max: 30, skip: (request) => request.method === 'GET' || request.method === 'HEAD' }));
  app.get('/api/session', (request, response) => {
    if (!localHost(request) || !sameLocalOrigin(request)) {
      response.status(403).json({ ok: false, error: { code: 'LOCAL_HOST_REQUIRED', message: 'Local host is required' } });
      return;
    }
    response.setHeader('Cache-Control', 'no-store');
    response.json({ ok: true, data: { token: configuredAccessToken, expires: 'process' } });
  });
  app.use('/api', requireLocalSession);
  app.use('/api', createApiRouter(apiOptions));
  app.use('/api', (request, response, next) => next(notFound('API endpoint was not found')));

  if (vite) {
    app.use(vite.middlewares);
  } else if (production) {
    if (!existsSync(path.join(distDirectory, 'index.html'))) {
      throw new AppError(500, 'DIST_NOT_FOUND', 'Production assets are missing; run npm run build first');
    }
    app.use(express.static(distDirectory, {
      index: false,
      etag: true,
      maxAge: '1h',
      setHeaders(response, filePath) {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          response.setHeader('cache-control', 'public, max-age=31536000, immutable');
        }
      },
    }));
    app.use((request, response, next) => {
      if (request.method === 'GET' && request.accepts('html')) {
        response.sendFile(path.join(distDirectory, 'index.html'));
      } else {
        next(notFound());
      }
    });
  } else {
    app.use((request, response, next) => next(notFound()));
  }

  app.use((error, request, response, next) => {
    if (error instanceof SyntaxError && error.status === 400 && 'body' in error) {
      next(badRequest('Request body contains invalid JSON'));
      return;
    }
    next(error);
  });
  app.use((error, request, response, next) => {
    logger.error('http.error', { requestId: request.id, method: request.method, path: request.path, code: error?.code, message: error?.message });
    errorMiddleware(error, request, response, next);
  });
  return app;
}

