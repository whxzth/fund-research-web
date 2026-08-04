import test from 'node:test';
import assert from 'node:assert/strict';
import {
  POLICY_SOURCES,
  assertAllowedPolicyUrl,
  clearPolicySourceCache,
  fetchPolicySource,
  parseGovernmentPolicyJson,
  parsePolicyHtml,
} from '../server/data/policySources.js';
import {
  US_LEADERS,
  clearGlobalMarketCache,
  fetchInstrumentHistory,
  parseMarketHistoryPayload,
} from '../server/data/globalMarkets.js';
import { alignLaggedReturns, calibrateLeadLag, latestOpportunity } from '../server/analytics/leadLag.js';
import { buildDailyReport, generateDailyMonitor } from '../server/services/dailyMonitor.js';
import {
  analyzePortfolioHoldings,
  buildPortfolioAdvice,
  classifyHoldingAdvice,
  normalizePortfolioInput,
} from '../server/services/portfolioAdvice.js';

function response(body, { status = 200, url = '' } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    text: async () => typeof body === 'string' ? body : JSON.stringify(body),
  };
}

test('policy parser accepts only allowlisted HTTPS sources and preserves citations', () => {
  const html = `
    <ul>
      <li><span>2026-08-03</span><a href="/zhengce/content/202608/content_1.htm">加快推动人工智能产业创新发展的指导意见</a></li>
      <li><span>2026-08-02</span><a href="https://www.gov.cn/zhengce/content/202608/content_2.htm">关于优化消费环境的通知</a></li>
      <li><a href="https://evil.example/2026-08-03">支持但不可信的外链</a></li>
    </ul>`;
  const items = parsePolicyHtml(html, POLICY_SOURCES[0], { now: new Date('2026-08-03T04:00:00Z') });
  assert.equal(items.length, 2);
  assert.equal(items[0].publishedAt, '2026-08-03');
  assert.equal(items[0].source.id, 'state-council');
  assert.match(items[0].url, /^https:\/\/www\.gov\.cn\//);
  assert.ok(items.some((item) => item.themes.includes('科技创新')));
  assert.equal(items.find((item) => item.title.includes('消费'))?.publishedAt, '2026-08-02');
  assert.throws(() => assertAllowedPolicyUrl('http://www.gov.cn/zhengce/'), /HTTPS/);
  assert.throws(() => assertAllowedPolicyUrl('https://evil.example/'), /allowlisted/);
});

test('government policy JSON parser preserves official metadata and deduplicates categories', () => {
  const payload = {
    searchVO: {
      catMap: {
        gongwen: {
          listVO: [{
            title: '<em>推动人工智能高质量发展的指导意见</em>',
            summary: '部署算力基础设施和软件创新。',
            url: 'https://www.gov.cn/zhengce/content/202608/content_8.htm',
            pubtimeStr: '2026-08-03',
            puborg: '国务院',
            pcode: '国发〔2026〕8号',
          }],
        },
        otherfile: {
          listVO: [{
            title: '推动人工智能高质量发展的指导意见',
            summary: '重复条目',
            url: 'https://www.gov.cn/zhengce/content/202608/content_8.htm',
            pubtimeStr: '2026-08-03',
          }],
        },
      },
    },
  };
  const items = parseGovernmentPolicyJson(payload, POLICY_SOURCES[0]);
  assert.equal(items.length, 1);
  assert.equal(items[0].agency, '国务院');
  assert.equal(items[0].documentNumber, '国发〔2026〕8号');
  assert.equal(items[0].summary, '部署算力基础设施和软件创新。');
  assert.match(items[0].contentHash, /^fnv1a-/);
});

test('policy fetch uses stale verified cache but never invents unavailable records', async () => {
  clearPolicySourceCache();
  const html = '<span>2026-08-03</span><a href="/zhengce/content/202608/a.htm">推动绿色低碳产业高质量发展的通知</a>';
  const first = await fetchPolicySource(POLICY_SOURCES[0], {
    now: new Date('2026-08-03T01:00:00Z'),
    fetchImpl: async (url) => response(html, { url: String(url) }),
    timeoutMs: 200,
  });
  assert.equal(first.status, 'ready');
  assert.equal(first.items.length, 1);
  const stale = await fetchPolicySource(POLICY_SOURCES[0], {
    now: new Date('2026-08-03T02:00:00Z'),
    forceRefresh: true,
    fetchImpl: async () => { throw new Error('offline'); },
    timeoutMs: 200,
  });
  assert.equal(stale.status, 'stale-cache');
  assert.equal(stale.items.length, 1);
  clearPolicySourceCache();
  const unavailable = await fetchPolicySource(POLICY_SOURCES[0], {
    now: new Date('2026-08-03T03:00:00Z'),
    fetchImpl: async () => { throw new Error('offline'); },
    timeoutMs: 200,
  });
  assert.equal(unavailable.status, 'unavailable');
  assert.deepEqual(unavailable.items, []);
});

test('MIIT policy fetch follows the official dynamic unit endpoint', async () => {
  clearPolicySourceCache();
  const source = POLICY_SOURCES.find((item) => item.id === 'miit');
  const page = `<script url="/api-gateway/unit" queryData="{'parseType':'buildstatic','pageId':'abc'}"></script>`;
  const dynamic = JSON.stringify({
    data: {
      html: '<span>2026-08-04</span><a href="/xwfb/gxdt/art/2026/item.html">Industrial policy update</a>',
    },
  });
  const result = await fetchPolicySource(source, {
    forceRefresh: true,
    now: new Date('2026-08-04T01:00:00Z'),
    timeoutMs: 200,
    fetchImpl: async (url) => response(String(url).includes('/api-gateway/unit') ? dynamic : page, { url: String(url) }),
  });
  assert.equal(result.status, 'ready');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].publishedAt, '2026-08-04');
  assert.match(result.items[0].url, /^https:\/\/www\.miit\.gov\.cn\//);
  clearPolicySourceCache();
});
test('market parser drops the current unfinished US daily bar', () => {
  const payload = {
    data: {
      name: 'NVIDIA',
      klines: [
        '2026-07-30,100,101,102,99,1000,100000,3,1,1,1',
        '2026-07-31,101,103,104,100,1100,110000,4,1.98,2,1',
        '2026-08-03,103,120,121,102,900,90000,18,16.5,17,1',
      ],
    },
  };
  // 19:00 UTC is 15:00 New York in August, before the completion threshold.
  const parsed = parseMarketHistoryPayload(payload, US_LEADERS[0], { now: new Date('2026-08-03T19:00:00Z') });
  assert.equal(parsed.asOf, '2026-07-31');
  assert.equal(parsed.session, 'completed_daily_close');
  assert.equal(parsed.history.length, 2);
  assert.ok(Math.abs(parsed.latest.change - (103 / 101 - 1)) < 1e-12);
});

test('market adapter reports unavailable without placeholder prices', async () => {
  clearGlobalMarketCache();
  const result = await fetchInstrumentHistory('NVDA', {
    now: new Date('2026-08-03T22:00:00Z'),
    fetchImpl: async () => { throw new Error('network down'); },
    timeoutMs: 200,
  });
  assert.equal(result.status, 'unavailable');
  assert.equal(result.latest, null);
  assert.deepEqual(result.history, []);
  assert.ok(result.source.url.startsWith('https://push2his.eastmoney.com/'));
});

test('lead-lag pairing consumes each completed US return at most once across holiday gaps', () => {
  const history = (dates) => dates.map((date, index) => ({ date, close: 100 + index }));
  const us = history(['2026-06-30', '2026-07-01', '2026-07-02', '2026-07-06']);
  const aShare = history(['2026-06-30', '2026-07-01', '2026-07-02', '2026-07-03', '2026-07-06', '2026-07-07']);
  const pairs = alignLaggedReturns(us, aShare, 0);
  assert.equal(new Set(pairs.map((pair) => pair.usDate)).size, pairs.length);
  assert.equal(pairs.find((pair) => pair.usDate === '2026-07-02')?.aDate, '2026-07-03');
});

test('non-zero calibrated lag never becomes an immediate next-session signal', () => {
  const us = [
    { date: '2026-06-30', close: 100 },
    { date: '2026-07-01', close: 100 },
    { date: '2026-07-02', close: 103 },
  ];
  const aShare = [
    { date: '2026-06-30', close: 100 },
    { date: '2026-07-01', close: 101 },
  ];
  const opportunity = latestOpportunity(us, aShare, {
    lag: 1,
    stability: 'direction-stable',
    strength: '中等',
    calibration: { slope: 0.8 },
  }, 0.01);
  assert.equal(opportunity.direction, 'unconfirmed');
  assert.equal(opportunity.expectedProxyReturn, null);
  assert.match(opportunity.reason, /等待 1 个美股交易日/);
});

function syntheticLinkedHistories(size = 140) {
  const us = [{ date: '2025-01-01', close: 100 }];
  const a = [{ date: '2025-01-01', close: 100 }];
  let usClose = 100;
  let aClose = 100;
  const returns = [0];
  for (let index = 1; index < size; index += 1) {
    const date = new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10);
    const usReturn = Math.sin(index * 0.73) * 0.018 + Math.cos(index * 0.19) * 0.006;
    returns.push(usReturn);
    usClose *= 1 + usReturn;
    const aReturn = returns[index - 1] * 0.72 + Math.sin(index * 1.91) * 0.0004;
    aClose *= 1 + aReturn;
    us.push({ date, close: usClose });
    a.push({ date, close: aClose });
  }
  return { us, a };
}

test('lead-lag calibration excludes same-date US closes and validates out of sample', () => {
  const { us, a } = syntheticLinkedHistories();
  const pairs = alignLaggedReturns(us, a, 0);
  assert.ok(pairs.every((pair) => pair.usDate < pair.aDate));
  const model = calibrateLeadLag(us, a, { maxLag: 3, minimumSamples: 40, window: 120 });
  assert.equal(model.status, 'ready');
  assert.equal(model.lag, 0);
  assert.equal(model.noLookahead, true);
  assert.ok(model.calibration.correlation > 0.95);
  assert.ok(model.validation.correlation > 0.95);
  assert.equal(model.stability, 'direction-stable');
});

function policyFixture() {
  return {
    status: 'partial',
    items: [{
      id: 'https://www.gov.cn/zhengce/test.htm',
      title: '加快推动人工智能产业创新发展的通知',
      url: 'https://www.gov.cn/zhengce/test.htm',
      publishedAt: '2026-08-03',
      themes: ['科技创新'],
      source: { id: 'state-council', name: '国务院政策文件', homeUrl: 'https://www.gov.cn/zhengce/' },
      retrievedAt: '2026-08-03T01:00:00.000Z',
    }],
    sources: [],
    failures: [{ source: { id: 'pbc', name: '中国人民银行' }, message: '请求超时' }],
  };
}

test('daily report keeps structured sections, failures, citations, and copyable markdown', () => {
  const marketData = {
    status: 'partial',
    usLeaders: [{ id: 'NVDA', ticker: 'NVDA', name: '英伟达', status: 'ready', asOf: '2026-07-31', session: 'completed_daily_close', latest: { close: 120, change: 0.023, changePct: 2.3 }, source: { id: 'market', name: '行情源', url: 'https://push2his.eastmoney.com/a', retrievedAt: '2026-08-03T01:00:00.000Z' } }],
    aShareIndices: [],
    failures: [{ id: 'TSLA', name: '特斯拉', message: '不可用' }],
  };
  const leadLag = { status: 'partial', items: [], methodology: { completedBarsOnly: true }, disclaimer: '相关不代表因果。' };
  const report = buildDailyReport({ policyDigest: policyFixture(), marketData, leadLag, now: new Date('2026-08-03T05:00:00Z') });
  assert.equal(report.reportDate, '2026-08-03');
  assert.equal(report.policies.items.length, 1);
  assert.equal(report.usLeaders.items[0].asOf, '2026-07-31');
  assert.ok(report.partialFailures.length >= 2);
  assert.ok(report.sources.some((source) => source.url === 'https://www.gov.cn/zhengce/test.htm'));
  assert.match(report.markdown, /## 1\. 今日利好政策汇总/);
  assert.match(report.markdown, /## 4\. 今日核心策略/);
  assert.match(report.markdown, /## 5\. 数据缺口/);
  assert.match(report.markdown, /## 6\. 来源/);
  assert.match(report.markdown, /## 7\. 风险说明/);
});

test('daily monitor isolates a rejected source instead of rejecting the report', async () => {
  const report = await generateDailyMonitor({
    now: new Date('2026-08-03T05:00:00Z'),
    fetchPolicies: async () => { throw new Error('policy unavailable'); },
    fetchMarkets: async () => ({ status: 'unavailable', usLeaders: [], aShareIndices: [], failures: [] }),
  });
  assert.equal(report.status, 'unavailable');
  assert.ok(report.partialFailures.some((failure) => failure.scope === '政策聚合'));
  assert.equal(typeof report.markdown, 'string');
});

function analysisFixture({ action = 'sell', latest = 4, stopLoss, totalFee: fee, type = '混合型-偏股' } = {}) {
  return {
    fund: { code: '000001', name: '测试基金', instrumentType: 'fund', latestUnitNav: latest, category: type },
    dataAsOf: '2026-08-01',
    dataStatus: { asOf: '2026-08-01', stale: false },
    signal: { action, label: action },
    plan: {
      status: 'ready',
      action,
      actionLabel: action,
      confidence: 0.6,
      targetWeight: action === 'buy' ? 0.2 : 0,
      maxWeight: 0.3,
      cashReserve: 0.2,
      exits: { ...(stopLoss === undefined ? {} : { stopLoss }), takeProfit: 6 },
      rationale: ['历史条件理由'],
      warnings: [],
    },
    crawlerData: fee === undefined ? { type } : { type, totalFee: fee },
  };
}

test('portfolio validation enforces fifty-fund limit and six-digit unique codes', () => {
  const valid = normalizePortfolioInput({ holdings: [{ code: '000001' }], riskProfile: 'balanced' });
  assert.equal(valid.holdings.length, 1);
  assert.equal(valid.cash, null);
  assert.throws(() => normalizePortfolioInput({ holdings: Array.from({ length: 51 }, (_, index) => ({ code: String(index).padStart(6, '0') })) }), /at most 50/);
  assert.throws(() => normalizePortfolioInput({ holdings: [{ code: '000001' }, { code: '000001' }] }), /Duplicate/);
  assert.throws(() => normalizePortfolioInput({ holdings: [{ code: 'abc' }] }), /six digits/);
  assert.throws(() => normalizePortfolioInput({ holdings: [{ code: '000001', shares: 'abc' }] }), /finite number/);
});

test('portfolio classifier never invents fees or stop-loss and only exits tiny positions with an exit signal', () => {
  const holding = { code: '000001', name: '测试基金', shares: 2, cost: 5, latestNav: null, type: '' };
  const item = classifyHoldingAdvice(holding, analysisFixture({ action: 'sell', latest: 4 }), { candidates: { bond: [], equity: [] } });
  assert.equal(item.categories.exitTiny, true);
  assert.equal(item.position.marketValue, 8);
  assert.equal(item.levels.stopLoss, null);
  assert.equal(item.fees, null);
  assert.equal(item.categories.switch, false);
  assert.ok(item.cautions.some((value) => value.includes('没有可核验止损线')));
  assert.ok(item.cautions.some((value) => value.includes('费用字段不完整')));
  const hold = classifyHoldingAdvice(holding, analysisFixture({ action: 'hold', latest: 4 }), { candidates: { bond: [], equity: [] } });
  assert.equal(hold.categories.exitTiny, false);
});

test('portfolio advice returns all required categories and preserves per-fund failures', async () => {
  const input = { holdings: [{ code: '000001', shares: 100, cost: 3 }, { code: '000002', shares: 10, cost: 1 }], cash: 1000, riskProfile: 'balanced' };
  const advice = await analyzePortfolioHoldings(input, {
    now: new Date('2026-08-03T05:00:00Z'),
    analyze: async (code) => {
      if (code === '000002') throw new Error('analysis failed');
      return analysisFixture({ action: 'buy', latest: 4, stopLoss: 3 });
    },
    getCandidates: async () => ({ bond: [], equity: [] }),
  });
  assert.equal(advice.summary.requested, 2);
  assert.equal(advice.summary.failed, 1);
  assert.ok(Array.isArray(advice.categories.reduce));
  assert.ok(Array.isArray(advice.categories.add));
  assert.ok(Array.isArray(advice.categories.switch));
  assert.ok(Array.isArray(advice.categories.exitTiny));
  assert.equal(advice.categories.dca.length, 2);
  assert.equal(advice.failures[0].code, '000002');
  assert.equal(advice.overall.valuationCoverage.total, 2);
});

test('pure portfolio builder exposes an explicitly conditional lower-fee switch candidate', () => {
  const portfolio = normalizePortfolioInput({ holdings: [{ code: '000001', shares: 100, cost: 4 }], cash: 1000 });
  const analysis = analysisFixture({ action: 'reduce', latest: 4, stopLoss: 3, totalFee: 1.2 });
  const result = buildPortfolioAdvice(portfolio, new Map([['000001', { code: '000001', analysis }]]), {
    now: new Date('2026-08-03T05:00:00Z'),
    candidates: { bond: [], equity: [{ code: '000009', name: '低费候选', type: '混合型-偏股', totalFee: 0.5 }] },
  });
  assert.equal(result.categories.switch.length, 1);
  assert.equal(result.categories.switch[0].switchCandidate.status, 'research-candidate');
  assert.match(result.categories.switch[0].switchCandidate.condition, /必须另行/);
});

