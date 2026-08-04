import http from 'node:http';
import { setDefaultResultOrder } from 'node:dns';
import { createApp } from './app.js';
import { createLogger } from './lib/logger.js';
import { startDailyMonitorScheduler } from './services/monitorScheduler.js';

const production = process.argv.includes('--production') || process.env.NODE_ENV === 'production';
const configuredPort = Number(process.env.PORT || 4310);
if (!Number.isInteger(configuredPort) || configuredPort < 1 || configuredPort > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535');
}

const dnsResultOrder = process.env.FUND_RESEARCH_DNS_ORDER || 'ipv6first';
if (!['ipv4first', 'ipv6first', 'verbatim'].includes(dnsResultOrder)) {
  throw new Error('FUND_RESEARCH_DNS_ORDER must be ipv4first, ipv6first, or verbatim');
}
setDefaultResultOrder(dnsResultOrder);

let vite = null;
if (!production) {
  const { createServer: createViteServer } = await import('vite');
  vite = await createViteServer({
    server: { middlewareMode: true },
    appType: 'spa',
  });
}

const app = createApp({ vite, production });
const server = http.createServer(app);
const logger = createLogger();
let stopMonitorScheduler = async () => {};
server.on('error', (error) => {
  if (error?.code === 'EADDRINUSE') {
    console.error(`Port ${configuredPort} is already in use. Reuse the running app or set PORT to another free port.`);
  } else {
    console.error('Unable to start Fund Research Web:', error);
  }
  process.exitCode = 1;
});
server.listen(configuredPort, '127.0.0.1', () => {
  stopMonitorScheduler = startDailyMonitorScheduler({ logger });
  console.log(`Fund Research Web running at http://127.0.0.1:${configuredPort}`);
});

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`Received ${signal}; shutting down`);
  const force = setTimeout(() => process.exit(1), 8_000);
  force.unref();
  const serverClosed = new Promise((resolve) => server.close(resolve));
  try {
    await Promise.all([serverClosed, stopMonitorScheduler()]);
    await vite?.close();
    clearTimeout(force);
    process.exit(0);
  } catch (error) {
    console.error('Unable to shut down Fund Research Web cleanly:', error);
    clearTimeout(force);
    process.exit(1);
  }
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

