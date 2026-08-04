import http from 'node:http';
import https from 'node:https';

function probe(url, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const client = url.startsWith('https:') ? https : http;
    const request = client.get(url, {
      agent: false,
      headers: { Accept: 'application/json', Connection: 'close' },
    }, (response) => {
      response.resume();
      response.once('end', () => finish(response.statusCode >= 200 && response.statusCode < 400));
      response.once('error', () => finish(false));
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error('health request timed out')));
    request.once('error', () => finish(false));
  });
}

async function main() {
  const [url, timeoutValue = '45000'] = process.argv.slice(2);
  const timeoutMs = Number(timeoutValue);
  if (!url || !/^https?:\/\//.test(url) || !Number.isFinite(timeoutMs) || timeoutMs < 250 || timeoutMs > 120_000) {
    console.error('Usage: node scripts/waitForHealth.mjs <http-url> <timeout-ms>');
    return 2;
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const remaining = Math.max(100, deadline - Date.now());
    if (await probe(url, Math.min(2_000, remaining))) return 0;
    await new Promise((resolve) => setTimeout(resolve, Math.min(250, Math.max(0, deadline - Date.now()))));
  }

  console.error(`Health check timed out after ${timeoutMs}ms: ${url}`);
  return 1;
}

process.exitCode = await main();