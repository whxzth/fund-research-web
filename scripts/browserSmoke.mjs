import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

const baseUrl = process.env.SMOKE_URL || 'http://127.0.0.1:4312/';
const browserPaths = process.platform === 'win32'
  ? [
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    ]
  : ['/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium'];
const executablePath = process.env.BROWSER_PATH || browserPaths.find(existsSync);

if (!executablePath) {
  throw new Error('No supported Edge/Chrome executable was found. Set BROWSER_PATH explicitly.');
}

const views = [
  { id: 'monitor', group: '\u9996\u9875', label: '\u6bcf\u65e5\u76d1\u63a7', sentinel: '.monitor-schedule-bar' },
  { id: 'decision', group: '\u9996\u9875', label: '\u4e70\u5356\u51b3\u7b56', sentinel: '#trade-fund-codes' },
  { id: 'market', group: '\u53d1\u73b0', label: '\u5e02\u573a\u7b5b\u9009', sentinel: '#market-search' },
  { id: 'analysis', group: '\u53d1\u73b0', label: '\u57fa\u91d1\u5206\u6790', sentinel: '#analysis-search' },
  { id: 'portfolio', group: '\u7ec4\u5408', label: '\u6a21\u62df\u6301\u4ed3', sentinel: '.portfolio-summary', extra: '[data-testid="portfolio-professional-panel"]' },
  { id: 'backtest', group: '\u590d\u76d8', label: '\u7b56\u7565\u56de\u6d4b', sentinel: '.backtest-workbench' },
  { id: 'crawler', group: '\u6570\u636e', label: '\u6570\u636e\u91c7\u96c6', sentinel: '.crawler-hero' },
];

async function waitForHeading(page, label) {
  await page.waitForFunction(
    (expected) => document.querySelector('.page-header h1')?.textContent.trim() === expected,
    label,
  );
}

async function openView(page, navigation, view) {
  await page.locator(navigation + ' button').filter({ hasText: view.group }).click();
  const current = (await page.locator('.page-header h1').textContent())?.trim();
  if (current !== view.label) {
    await page.locator('.context-subnav button').filter({ hasText: view.label }).click();
  }
  await waitForHeading(page, view.label);
  await page.locator(view.sentinel).waitFor({ state: 'visible' });
  if (view.extra) await page.locator(view.extra).waitFor({ state: 'visible' });
}

async function verifyViewport(browser, name, viewport) {
  const page = await browser.newPage({ viewport, isMobile: name === 'mobile' });
  const errors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push('console: ' + message.text());
  });
  page.on('pageerror', (error) => errors.push('page: ' + error.message));
  page.on('response', (response) => {
    if (response.status() >= 500) errors.push('http ' + response.status() + ': ' + response.url());
  });

  await page.goto(baseUrl, { waitUntil: 'networkidle', timeout: 30_000 });
  const navigation = name === 'mobile' ? '.mobile-bottom-nav' : '.primary-nav';
  const layout = {
    sidebar: await page.locator('.app-sidebar').isVisible(),
    mobileTopbar: await page.locator('.mobile-topbar').isVisible(),
    mobileNavigation: await page.locator('.mobile-bottom-nav').isVisible(),
  };
  const expectedLayout = name === 'mobile'
    ? { sidebar: false, mobileTopbar: true, mobileNavigation: true }
    : { sidebar: true, mobileTopbar: false, mobileNavigation: false };
  if (JSON.stringify(layout) !== JSON.stringify(expectedLayout)) {
    throw new Error(name + ': responsive navigation mismatch ' + JSON.stringify(layout));
  }
  const navigationCount = await page.locator(navigation + ' button').count();
  if (navigationCount !== 5) throw new Error(name + ': expected five primary entries, got ' + navigationCount);

  for (const view of views) {
    await openView(page, navigation, view);
    const activeCount = await page.locator(navigation + ' button.active').count();
    if (activeCount !== 1) throw new Error(name + '/' + view.label + ': expected one active navigation item, got ' + activeCount);
    const hash = await page.evaluate(() => window.location.hash);
    if (hash !== '#' + view.id) throw new Error(name + '/' + view.label + ': legacy hash mismatch ' + hash);
    const dimensions = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth }));
    if (dimensions.scrollWidth > dimensions.clientWidth + 1) {
      throw new Error(name + '/' + view.label + ': horizontal overflow ' + dimensions.scrollWidth + 'px > ' + dimensions.clientWidth + 'px');
    }
  }

  await openView(page, navigation, views[0]);
  const scheduleDetail = (await page.locator('.monitor-schedule-status small').textContent())?.trim();
  if (!scheduleDetail) throw new Error(name + ': automatic monitor status detail is empty');

  await page.evaluate(() => navigator.serviceWorker?.ready);
  await page.reload({ waitUntil: 'networkidle' });
  if (!await page.evaluate(() => Boolean(navigator.serviceWorker?.controller))) errors.push('service worker: page is not controlled after reload');
  await page.close();
  if (errors.length) throw new Error(name + ' browser smoke failed:\n' + errors.join('\n'));
  return { name, primaryEntries: 5, compatibleViews: views.length, viewport };
}

const browser = await chromium.launch({ headless: true, executablePath });
try {
  const results = [];
  results.push(await verifyViewport(browser, 'desktop', { width: 1440, height: 1000 }));
  results.push(await verifyViewport(browser, 'mobile', { width: 390, height: 844 }));
  console.log(JSON.stringify({ ok: true, baseUrl, results }, null, 2));
} finally {
  await browser.close();
}
