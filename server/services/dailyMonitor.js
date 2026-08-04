import { buildLeadLagOpportunities } from '../analytics/leadLag.js';
import { fetchGlobalMarketData } from '../data/globalMarkets.js';
import { fetchPolicyDigest } from '../data/policySources.js';

const REPORT_TIME_ZONE = 'Asia/Shanghai';

function asDate(value = new Date()) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError('now must be a valid date');
  return date;
}

function reportDate(now) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: REPORT_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(asDate(now));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function finite(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function safeMessage(error) {
  return String(error?.message || error || '数据源暂时不可用').replace(/\s+/g, ' ').trim().slice(0, 180);
}

function policyAssessment(item) {
  const text = item?.title || '';
  const supportive = [...text.matchAll(/支持|促进|加快|扩大|优化|提升|推动|鼓励|便利|创新|补贴|降准|降息/g)].map((match) => match[0]);
  return {
    tone: supportive.length ? 'supportive' : 'unclassified',
    basis: [...new Set(supportive)],
    confidence: supportive.length ? 'headline-keyword-only' : 'insufficient-text',
    note: supportive.length
      ? '标题含明确支持性措辞，仍需阅读原文确认适用范围、力度与生效条件。'
      : '仅凭标题不能判定为利好，保留为待阅读政策信息。',
  };
}

function buildPolicySection(policyDigest, date) {
  const all = Array.isArray(policyDigest?.items) ? policyDigest.items : [];
  const today = all.filter((item) => item.publishedAt === date);
  const selected = (today.length ? today : all).slice(0, 18).map((item) => ({
    ...item,
    isToday: item.publishedAt === date,
    assessment: policyAssessment(item),
  }));
  return {
    title: `今日利好政策汇总（${date}）`,
    status: policyDigest?.status || 'unavailable',
    scope: today.length ? 'today' : selected.length ? 'latest-available' : 'unavailable',
    todayCount: today.length,
    items: selected,
    sources: policyDigest?.sources || [],
    note: today.length
      ? '已列出官网页面中发布日期为今日的条目；利好判断仅作标题级初筛。'
      : selected.length ? '未识别到发布日期为今日的条目，以下展示官网最近可核验条目。' : '官方页面当前未返回可核验条目。',
  };
}

function buildUsSection(marketData) {
  const items = (marketData?.usLeaders || []).map((item) => ({
    ticker: item.ticker,
    name: item.name,
    status: item.status,
    asOf: item.asOf,
    session: item.session,
    close: item.latest?.close ?? null,
    change: item.latest?.change ?? null,
    changePct: item.latest?.changePct ?? null,
    source: item.source,
    error: item.error || null,
  }));
  return {
    title: '美股夜盘异动与A股联动预测',
    status: marketData?.status || 'unavailable',
    items,
    note: '涨跌幅来自最近一个已经完成的美股日线；盘前、盘中和盘后未完成波动不计入。',
  };
}

function buildLagSection(leadLag) {
  return {
    title: 'A股慢半拍机会分析',
    status: leadLag?.status || 'unavailable',
    items: leadLag?.items || [],
    methodology: leadLag?.methodology || null,
    disclaimer: leadLag?.disclaimer || '跨市场相关不代表因果。',
  };
}

function distinct(values) {
  return [...new Set(values.filter(Boolean))];
}

export function buildCoreStrategy({ policies, usLeaders, lagOpportunities }) {
  const validUs = (usLeaders?.items || []).filter((item) => finite(item.change) !== null);
  const averageUsMove = validUs.length ? validUs.reduce((sum, item) => sum + item.change, 0) / validUs.length : null;
  const positiveUs = validUs.filter((item) => item.change > 0).length;
  const negativeUs = validUs.filter((item) => item.change < 0).length;
  const upLinks = (lagOpportunities?.items || []).filter((item) => item.opportunity?.direction === 'watch-up');
  const downLinks = (lagOpportunities?.items || []).filter((item) => item.opportunity?.direction === 'watch-down');
  const policyThemes = distinct((policies?.items || [])
    .filter((item) => item.assessment?.tone === 'supportive')
    .flatMap((item) => item.themes || []));

  let riskTone = '数据不足';
  if (validUs.length >= 3) {
    if (averageUsMove >= 0.01 && positiveUs >= 4) riskTone = '外盘偏强，等待A股确认';
    else if (averageUsMove <= -0.01 && negativeUs >= 4) riskTone = '外盘偏弱，优先控制风险';
    else riskTone = '外盘分化，以A股自身信号为准';
  }
  const focus = distinct([
    ...policyThemes.map((theme) => `政策主题：${theme}`),
    ...upLinks.map((item) => `${item.theme}（等待 ${item.proxyName || item.proxyCode} 确认）`),
  ]).slice(0, 8);
  const avoid = distinct([
    downLinks.length ? '对外盘负向异动对应主题追涨' : null,
    '仅凭新闻标题或单日美股涨幅直接提高仓位',
    '在来源过期、相关性未通过样本外验证时执行方向交易',
  ]);
  return {
    title: '今日核心策略',
    riskTone,
    marketEvidence: {
      validUsCount: validUs.length,
      averageUsMove,
      positiveUsCount: positiveUs,
      negativeUsCount: negativeUs,
      confirmedUpLinks: upLinks.length,
      confirmedDownLinks: downLinks.length,
    },
    positionGuidance: upLinks.length
      ? '保持原有风险预算；只在A股代理完成确认后分批执行，不因美股单日上涨一次性加仓。'
      : downLinks.length ? '暂停主动扩张仓位，优先复核止损、现金储备和单项仓位上限。' : '维持既定仓位与现金约束，等待A股价格确认。',
    focus,
    avoid,
    conditions: {
      confirm: distinct(upLinks.flatMap((item) => item.confirmationConditions || [])).slice(0, 6),
      invalidate: distinct([...downLinks, ...upLinks].flatMap((item) => item.invalidationConditions || [])).slice(0, 6),
    },
    disclaimer: '核心策略是条件式研究计划，不是自动交易指令。',
  };
}

function collectSources(policies, usLeaders, lagOpportunities) {
  const values = [];
  for (const item of policies?.items || []) {
    values.push({
      id: item.source?.id || item.url,
      name: item.source?.name || '官方政策原文',
      url: item.url,
      publishedAt: item.publishedAt,
      retrievedAt: item.retrievedAt || null,
    });
  }
  for (const item of usLeaders?.items || []) {
    if (!item.source?.url) continue;
    values.push({ id: `${item.source.id}:${item.ticker}`, name: `${item.source.name} · ${item.ticker}`, url: item.source.url, publishedAt: item.asOf, retrievedAt: item.source.retrievedAt || null });
  }
  for (const item of lagOpportunities?.items || []) {
    for (const [market, source] of Object.entries(item.source || {})) {
      if (!source?.url) continue;
      values.push({ id: `${source.id}:${market}:${item.ticker}:${item.proxyCode}`, name: `${source.name} · ${market === 'us' ? item.ticker : item.proxyName || item.proxyCode}`, url: source.url, publishedAt: market === 'us' ? item.asOf?.us : item.asOf?.aShare, retrievedAt: source.retrievedAt || null });
    }
  }
  return [...new Map(values.map((item) => [`${item.name}|${item.url}|${item.publishedAt || ''}`, item])).values()];
}

function markdownText(value) {
  return String(value ?? '').replace(/[\\`*_{}\[\]<>]/g, (match) => `\\${match}`).replace(/\s+/g, ' ').trim();
}

function percent(value) {
  const number = finite(value);
  return number === null ? '--' : `${number >= 0 ? '+' : ''}${(number * 100).toFixed(2)}%`;
}

export function renderDailyReportMarkdown(report) {
  const lines = [`# A股每日监控（${report.reportDate}）`, ''];
  lines.push(`## 1. ${report.policies.title}`, '');
  if (!report.policies.items.length) lines.push(`- ${report.policies.note}`);
  for (const item of report.policies.items) {
    const scope = item.isToday ? '今日' : `最近：${item.publishedAt}`;
    const themes = item.themes?.length ? `；主题：${item.themes.join('、')}` : '';
    lines.push(`- [${markdownText(item.title)}](${item.url})（${markdownText(item.source?.name)}，${scope}${themes}）`);
  }
  lines.push('', `> ${report.policies.note}`, '');

  lines.push(`## 2. ${report.lagOpportunities.title}`, '');
  const lagReady = report.lagOpportunities.items.filter((item) => item.status === 'ready');
  if (!lagReady.length) lines.push('- 暂无通过最低样本要求的跨市场观察。');
  for (const item of lagReady) {
    lines.push(`- **${item.ticker} → ${markdownText(item.proxyName || item.proxyCode)}**：${markdownText(item.opportunity?.reason || '待确认')}；样本外相关 ${item.model?.validation?.correlation ?? '--'}；美股变动 ${percent(item.opportunity?.usMove)}。`);
  }
  lines.push('', `> ${report.lagOpportunities.disclaimer}`, '');

  lines.push(`## 3. ${report.usLeaders.title}`, '');
  if (!report.usLeaders.items.length) lines.push('- 美股行情不可用。');
  for (const item of report.usLeaders.items) {
    lines.push(item.status === 'unavailable'
      ? `- **${item.ticker}**：数据不可用（${markdownText(item.error)}）`
      : `- **${item.ticker} ${markdownText(item.name)}**：${percent(item.change)}，收盘 ${item.close ?? '--'}，数据截至 ${item.asOf}（${item.session}）。`);
  }
  lines.push('', `> ${report.usLeaders.note}`, '');

  lines.push(`## 4. ${report.coreStrategy.title}`, '', `- 风险基调：${report.coreStrategy.riskTone}`, `- 仓位建议：${report.coreStrategy.positionGuidance}`);
  if (report.coreStrategy.focus.length) lines.push(`- 关注：${report.coreStrategy.focus.join('；')}`);
  if (report.coreStrategy.avoid.length) lines.push(`- 避免：${report.coreStrategy.avoid.join('；')}`);
  lines.push('');

  lines.push('## 5. 数据缺口', '');
  if (!report.partialFailures.length) lines.push('- 当前未发现明确的数据源失败；仍需以原始官网和交易平台复核。');
  for (const failure of report.partialFailures) lines.push(`- ${markdownText(failure.scope)}：${markdownText(failure.message)}`);
  lines.push('');

  lines.push('## 6. 来源', '');
  if (!report.sources.length) lines.push('- 暂无可核验来源。');
  for (const source of report.sources) lines.push(`- [${markdownText(source.name)}](${source.url})${source.publishedAt ? `，数据/发布日期 ${source.publishedAt}` : ''}`);
  lines.push('', '## 7. 风险说明', '', report.disclaimer, '');
  return lines.join('\n');
}

export function buildDailyReport({ policyDigest, marketData, leadLag, now = new Date(), extraFailures = [] }) {
  const timestamp = asDate(now);
  const date = reportDate(timestamp);
  const policies = buildPolicySection(policyDigest, date);
  const usLeaders = buildUsSection(marketData);
  const lagOpportunities = buildLagSection(leadLag);
  const coreStrategy = buildCoreStrategy({ policies, usLeaders, lagOpportunities });
  const partialFailures = [
    ...(policyDigest?.failures || []).map((failure) => ({ scope: '政策源', source: failure.source, message: failure.message })),
    ...(policyDigest?.sources || [])
      .filter((source) => source.status === 'stale-cache')
      .map((source) => ({ scope: '政策源降级缓存', source: source.source, message: `官网刷新失败，使用 ${source.retrievedAt || '最近一次'} 的已验证缓存。` })),
    ...(marketData?.failures || []).map((failure) => ({ scope: `市场行情 ${failure.id || failure.name}`, source: failure.source, message: failure.message })),
    ...[...(marketData?.usLeaders || []), ...(marketData?.aShareIndices || [])]
      .filter((item) => item.status === 'stale-cache')
      .map((item) => ({ scope: `市场行情降级缓存 ${item.ticker || item.name}`, source: item.source, message: `行情刷新失败，使用 ${item.asOf || '最近交易日'} 的已验证缓存。` })),
    ...extraFailures,
  ];
  const sources = collectSources(policies, usLeaders, lagOpportunities);
  const report = {
    reportDate: date,
    generatedAt: timestamp.toISOString(),
    timezone: REPORT_TIME_ZONE,
    status: !policies.items.length && !usLeaders.items.some((item) => item.status !== 'unavailable')
      ? 'unavailable'
      : partialFailures.length || [policies.status, usLeaders.status, lagOpportunities.status].some((status) => status !== 'ready') ? 'partial' : 'ready',
    policies,
    usLeaders,
    lagOpportunities,
    coreStrategy,
    sources,
    partialFailures,
    disclaimer: '本报告只整合公开信息、完整日线和历史相关性，不构成投资建议、收益承诺或自动交易指令。政策标题需阅读全文，美股与A股相关不代表因果，交易前请核对官方数据。',
  };
  return { ...report, markdown: renderDailyReportMarkdown(report) };
}

export async function generateDailyMonitor({
  forceRefresh = false,
  now = new Date(),
  fetchImpl = globalThis.fetch,
  policyOptions = {},
  marketOptions = {},
  leadLagOptions = {},
  fetchPolicies = fetchPolicyDigest,
  fetchMarkets = fetchGlobalMarketData,
} = {}) {
  const timestamp = asDate(now);
  if (typeof fetchPolicies !== 'function' || typeof fetchMarkets !== 'function') throw new TypeError('fetchPolicies and fetchMarkets must be functions');
  const [policyResult, marketResult] = await Promise.allSettled([
    fetchPolicies({ ...policyOptions, fetchImpl, forceRefresh, now: timestamp }),
    fetchMarkets({ ...marketOptions, fetchImpl, forceRefresh, now: timestamp }),
  ]);
  const extraFailures = [];
  const policyDigest = policyResult.status === 'fulfilled'
    ? policyResult.value
    : { status: 'unavailable', items: [], sources: [], failures: [] };
  if (policyResult.status === 'rejected') extraFailures.push({ scope: '政策聚合', message: safeMessage(policyResult.reason) });
  const marketData = marketResult.status === 'fulfilled'
    ? marketResult.value
    : { status: 'unavailable', usLeaders: [], aShareIndices: [], failures: [] };
  if (marketResult.status === 'rejected') extraFailures.push({ scope: '全球市场聚合', message: safeMessage(marketResult.reason) });
  let leadLag;
  try {
    leadLag = buildLeadLagOpportunities(marketData, leadLagOptions);
  } catch (error) {
    leadLag = { status: 'unavailable', items: [], methodology: null, disclaimer: '跨市场分析当前不可用。' };
    extraFailures.push({ scope: '跨市场分析', message: safeMessage(error) });
  }
  return buildDailyReport({ policyDigest, marketData, leadLag, now: timestamp, extraFailures });
}

export { REPORT_TIME_ZONE };

