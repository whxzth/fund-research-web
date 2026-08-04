import { getCrawlerCandidates } from '../integrations/fundCrawler.js';
import { badRequest } from '../lib/errors.js';
import { analyzeFund } from './analysis-v2.js';

const RISK_PROFILES = new Set(['conservative', 'balanced', 'aggressive']);
const MAX_HOLDINGS = 50;
const TINY_POSITION_VALUE = 10;

function asDate(value = new Date()) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) throw badRequest('now must be a valid date');
  return date;
}

function finite(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function optionalNumber(value, field, { minimum = 0, maximum = 1_000_000_000_000, positive = false } = {}) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) throw badRequest(`${field} must be a finite number`);
  if (number < minimum || number > maximum || (positive && number <= 0)) {
    throw badRequest(`${field} is outside the allowed range`);
  }
  return number;
}

function normalizedText(value, maximum = 80) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, maximum) : '';
}

export function normalizePortfolioInput(input) {
  const request = Array.isArray(input) ? { holdings: input } : input;
  if (!request || typeof request !== 'object') throw badRequest('Portfolio request must be a JSON object');
  if (!Array.isArray(request.holdings) || request.holdings.length < 1) throw badRequest('holdings must contain at least one fund');
  if (request.holdings.length > MAX_HOLDINGS) throw badRequest(`holdings may contain at most ${MAX_HOLDINGS} funds`);
  const riskProfile = String(request.riskProfile || request.risk || 'balanced');
  if (!RISK_PROFILES.has(riskProfile)) throw badRequest('riskProfile must be conservative, balanced, or aggressive');
  const seen = new Set();
  const holdings = request.holdings.map((holding, index) => {
    if (!holding || typeof holding !== 'object' || Array.isArray(holding)) throw badRequest(`holdings[${index}] must be an object`);
    const code = String(holding.code || '').trim();
    if (!/^\d{6}$/.test(code)) throw badRequest(`holdings[${index}].code must contain exactly six digits`);
    if (seen.has(code)) throw badRequest(`Duplicate fund code: ${code}`);
    seen.add(code);
    return {
      code,
      name: normalizedText(holding.name) || code,
      type: normalizedText(holding.type, 50),
      shares: optionalNumber(holding.shares, `holdings[${index}].shares`, { minimum: 0 }),
      cost: optionalNumber(holding.cost, `holdings[${index}].cost`, { positive: true }),
      latestNav: optionalNumber(holding.latestNav, `holdings[${index}].latestNav`, { positive: true }),
    };
  });
  return {
    riskProfile,
    cash: optionalNumber(request.cash, 'cash', { minimum: 0, maximum: 100_000_000_000 }),
    holdings,
  };
}

function analysisPrice(holding, analysis) {
  const fund = analysis?.fund || {};
  const instrumentType = fund.instrumentType || analysis?.dataStatus?.instrumentType;
  const candidates = instrumentType === 'etf'
    ? [fund.latestAnalysisNav, fund.latestClose, fund.latestNav, analysis?.metrics?.latestNav, holding.latestNav]
    : [fund.latestUnitNav, fund.latestNav, analysis?.metrics?.latestNav, fund.latestAnalysisNav, holding.latestNav];
  return candidates.map(finite).find((value) => value !== null && value > 0) ?? null;
}

function totalFee(crawlerData) {
  const direct = finite(crawlerData?.totalFee);
  if (direct !== null) return direct;
  const management = finite(crawlerData?.managementFee);
  const custody = finite(crawlerData?.custodyFee);
  const sales = finite(crawlerData?.salesFee);
  if (management === null || custody === null) return null;
  return management + custody + (sales ?? 0);
}

function findSwitchCandidate(analysis, candidates) {
  const current = analysis?.crawlerData;
  const currentFee = totalFee(current);
  if (!current?.type || currentFee === null) return null;
  const rows = [...(candidates?.bond || []), ...(candidates?.equity || [])]
    .filter((candidate) => candidate.code !== analysis?.fund?.code
      && candidate.type === current.type
      && finite(candidate.totalFee) !== null
      && candidate.totalFee + 0.1 < currentFee)
    .sort((left, right) => left.totalFee - right.totalFee);
  const candidate = rows[0];
  if (!candidate) return null;
  return {
    code: candidate.code,
    name: candidate.name || candidate.code,
    type: candidate.type,
    currentFee,
    candidateFee: candidate.totalFee,
    feeDifference: currentFee - candidate.totalFee,
    status: 'research-candidate',
    condition: '仅作为同类型低费率候选；必须另行完成净值趋势、风险、申赎限制和税费验证后再决定。',
  };
}

function reasonList(values) {
  return [...new Set(values.filter(Boolean))];
}

export function classifyHoldingAdvice(holding, analysis, {
  totalAssets = null,
  allocationReliable = false,
  cash = null,
  candidates = null,
} = {}) {
  if (!holding?.code) throw new TypeError('holding requires a code');
  if (!analysis) {
    return {
      code: holding.code,
      name: holding.name || holding.code,
      status: 'unavailable',
      operation: '暂停并复核数据',
      action: 'wait',
      actionLabel: '数据不可用',
      categories: { reduce: false, add: false, switch: false, exitTiny: false },
      position: { shares: holding.shares, latestNav: holding.latestNav, marketValue: null, allocation: null, pnlRate: null },
      levels: { stopLoss: null, takeProfit: null },
      fees: null,
      dca: { action: 'pause', label: '暂停定投', reason: '基金分析数据不可用，不能验证趋势和计划边界。' },
      reasons: ['基金分析数据不可用'],
      cautions: ['不得使用缺失数据推导费用、止损线或目标仓位。'],
    };
  }

  const plan = analysis.plan || null;
  const signal = analysis.signal || {};
  const latestNav = analysisPrice(holding, analysis);
  const shares = finite(holding.shares);
  const cost = finite(holding.cost);
  const marketValue = shares !== null && latestNav !== null ? shares * latestNav : null;
  const pnlRate = cost !== null && latestNav !== null ? latestNav / cost - 1 : null;
  const allocation = allocationReliable && marketValue !== null && totalAssets > 0 ? marketValue / totalAssets : null;
  const stopLoss = finite(plan?.exits?.stopLoss);
  const takeProfit = finite(plan?.exits?.takeProfit);
  const targetWeight = finite(plan?.targetWeight);
  const maxWeight = finite(plan?.maxWeight);
  const action = plan?.action || signal.action || 'wait';
  const stale = Boolean(analysis?.dataStatus?.stale);
  const breachedStop = stopLoss !== null && latestNav !== null && latestNav <= stopLoss;
  const overweight = maxWeight !== null && allocation !== null && allocation > maxWeight;
  const planReduce = action === 'reduce' || action === 'sell';
  const tinyExit = marketValue !== null && marketValue < TINY_POSITION_VALUE && (planReduce || breachedStop);
  const reduce = !tinyExit && (planReduce || breachedStop || overweight);
  const belowTarget = targetWeight === null || allocation === null || allocation < targetWeight;
  const hasCash = cash === null || cash > 0;
  const add = !reduce && !tinyExit && !stale && plan?.status === 'ready'
    && (action === 'buy' || action === 'accumulate') && belowTarget && hasCash;
  const switchCandidate = (reduce || tinyExit) ? findSwitchCandidate(analysis, candidates) : null;
  const fee = totalFee(analysis.crawlerData);

  let operation = '持有并复核';
  if (tinyExit) operation = '清理小额试仓';
  else if (breachedStop) operation = '优先减仓并核对止损条件';
  else if (reduce) operation = action === 'sell' ? '分批退出' : '分批减仓';
  else if (add) operation = action === 'buy' ? '满足确认条件后分批加仓' : '小额定投或首批关注';
  else if (stale || plan?.status === 'wait') operation = '等待数据或条件确认';

  let dcaAction = 'maintain';
  let dcaLabel = '维持原定投节奏';
  let dcaReason = '当前没有明确的加速或暂停条件。';
  if (stale || plan?.status === 'wait' || reduce || tinyExit) {
    dcaAction = 'pause';
    dcaLabel = '暂停新增定投';
    dcaReason = stale ? '数据超过新鲜度阈值。' : '现有计划为等待、减仓或退出。';
  } else if (add) {
    dcaAction = action === 'buy' && finite(plan?.confidence) >= 0.5 ? 'increase-conditionally' : 'continue';
    dcaLabel = dcaAction === 'increase-conditionally' ? '确认后分批提高定投' : '继续小额定投';
    dcaReason = '计划处于可执行状态，且未达到目标仓位。';
  }

  const reasons = reasonList([
    breachedStop ? `最新净值已达到真实计划止损线 ${stopLoss}` : null,
    overweight ? `已知仓位 ${(allocation * 100).toFixed(1)}% 超过计划上限 ${(maxWeight * 100).toFixed(1)}%` : null,
    planReduce ? `计划动作：${plan?.actionLabel || signal.label || action}` : null,
    add ? `计划动作：${plan?.actionLabel || signal.label || action}，且仓位条件允许` : null,
    tinyExit ? `已知市值 ${marketValue.toFixed(2)} 元低于 ${TINY_POSITION_VALUE} 元且存在退出条件` : null,
    ...((plan?.rationale || signal.reasons || []).slice(0, 3)),
  ]);
  const cautions = reasonList([
    stale ? '分析数据已过期，不应新增仓位。' : null,
    stopLoss === null ? '当前计划没有可核验止损线，未据此生成止损判断。' : null,
    fee === null ? '爬虫费用字段不完整，未据此生成高费率判断。' : null,
    allocationReliable ? null : '现金或部分市值缺失，未执行精确仓位上限判断。',
    ...(plan?.warnings || signal.cautions || []),
  ]);

  return {
    code: holding.code,
    name: analysis?.fund?.name || holding.name || holding.code,
    type: analysis?.fund?.category || analysis?.crawlerData?.type || holding.type || '',
    status: 'ready',
    dataAsOf: analysis.dataAsOf || analysis?.dataStatus?.asOf || null,
    operation,
    action,
    actionLabel: plan?.actionLabel || signal.label || action,
    categories: { reduce, add, switch: Boolean(switchCandidate), exitTiny: tinyExit },
    position: { shares, cost, latestNav, marketValue, allocation, pnlRate, targetWeight, maxWeight },
    levels: { stopLoss, takeProfit },
    fees: fee === null ? null : { totalFee: fee, unit: 'percent-per-year', source: 'FundCrawler CSV' },
    switchCandidate,
    dca: { action: dcaAction, label: dcaLabel, reason: dcaReason },
    reasons,
    cautions,
  };
}

function asAnalysisMap(results) {
  if (results instanceof Map) return results;
  const values = Array.isArray(results) ? results : [];
  return new Map(values.map((item) => [item.code, item]));
}

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((left, right) => left - right);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function buildPortfolioAdvice(portfolio, analysisResults, {
  candidates = { bond: [], equity: [] },
  now = new Date(),
  marketContext = null,
} = {}) {
  const normalized = portfolio?.holdings ? portfolio : normalizePortfolioInput(portfolio);
  const resultMap = asAnalysisMap(analysisResults);
  const resolved = normalized.holdings.map((holding) => {
    const result = resultMap.get(holding.code);
    const analysis = result?.analysis || (result && !result.error ? result : null);
    const latestNav = analysis ? analysisPrice(holding, analysis) : holding.latestNav;
    const marketValue = holding.shares !== null && latestNav !== null ? holding.shares * latestNav : null;
    return { holding, result, analysis, marketValue };
  });
  const allValued = resolved.every((item) => item.marketValue !== null);
  const investedValue = resolved.reduce((sum, item) => sum + (item.marketValue ?? 0), 0);
  const allocationReliable = allValued && normalized.cash !== null;
  const totalAssets = allocationReliable ? investedValue + normalized.cash : null;
  const items = resolved.map(({ holding, analysis }) => classifyHoldingAdvice(holding, analysis, {
    totalAssets,
    allocationReliable,
    cash: normalized.cash,
    candidates,
  }));

  const categories = {
    reduce: items.filter((item) => item.categories.reduce),
    add: items.filter((item) => item.categories.add),
    switch: items.filter((item) => item.categories.switch).map((item) => ({ ...item, operation: '仅列入转换比较，不自动转换' })),
    exitTiny: items.filter((item) => item.categories.exitTiny),
    dca: items.map((item) => ({ code: item.code, name: item.name, ...item.dca, dataAsOf: item.dataAsOf, cautions: item.cautions })),
  };
  const failures = resolved.filter((item) => item.result?.error || !item.analysis).map((item) => ({
    code: item.holding.code,
    name: item.holding.name,
    message: String(item.result?.error?.message || item.result?.error || '基金分析不可用').slice(0, 180),
  }));
  const cashReserves = resolved.map((item) => finite(item.analysis?.plan?.cashReserve)).filter((value) => value !== null);
  const reserve = median(cashReserves);
  const targetUpper = reserve === null ? null : Math.max(0, Math.min(1, 1 - reserve));
  const targetLower = targetUpper === null ? null : Math.max(0, targetUpper - 0.1);
  const currentInvestedWeight = totalAssets && allocationReliable ? investedValue / totalAssets : null;
  let direction = 'hold-and-review';
  if (categories.reduce.length + categories.exitTiny.length > categories.add.length) direction = 'reduce-risk';
  else if (categories.add.length > 0 && !categories.reduce.length && !categories.exitTiny.length) direction = 'add-only-after-confirmation';
  const overall = {
    direction,
    currentInvestedWeight,
    targetInvestedRange: targetLower === null ? null : { minimum: targetLower, maximum: targetUpper, basis: '现有单基金计划现金储备中位数' },
    investedValue: allValued ? investedValue : null,
    cash: normalized.cash,
    totalAssets,
    valuationCoverage: { known: resolved.filter((item) => item.marketValue !== null).length, total: resolved.length },
    marketTone: marketContext?.coreStrategy?.riskTone || marketContext?.riskTone || null,
    guidance: direction === 'reduce-risk'
      ? '先处理止损、减仓和小额退出项，再评估新增仓位。'
      : direction === 'add-only-after-confirmation' ? '保留现金储备，仅对通过确认条件且低于目标仓位的基金分批执行。' : '维持当前风险预算，逐项等待下一次计划复核。',
  };
  return {
    generatedAt: asDate(now).toISOString(),
    riskProfile: normalized.riskProfile,
    summary: {
      requested: normalized.holdings.length,
      analyzed: normalized.holdings.length - failures.length,
      failed: failures.length,
      reduce: categories.reduce.length,
      add: categories.add.length,
      switch: categories.switch.length,
      exitTiny: categories.exitTiny.length,
    },
    categories,
    overall,
    failures,
    disclaimer: '持仓建议是基于公开数据的条件式研究分类，不会发起交易。费用、止损线、净值或仓位缺失时对应判断会被跳过；转换候选必须另行核验申赎、税费、风险与适当性。',
  };
}

async function mapLimit(values, limit, worker) {
  const results = new Array(values.length);
  let cursor = 0;
  async function consume() {
    while (cursor < values.length) {
      const index = cursor;
      cursor += 1;
      try {
        results[index] = { status: 'fulfilled', value: await worker(values[index]) };
      } catch (error) {
        results[index] = { status: 'rejected', reason: error };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, consume));
  return results;
}

export async function analyzePortfolioHoldings(input, {
  analyze = analyzeFund,
  getCandidates = getCrawlerCandidates,
  marketContext = null,
  now = new Date(),
  concurrency = 4,
} = {}) {
  const portfolio = normalizePortfolioInput(input);
  if (typeof analyze !== 'function' || typeof getCandidates !== 'function') throw new TypeError('analyze and getCandidates must be functions');
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) throw badRequest('concurrency must be between 1 and 8');
  const settled = await mapLimit(portfolio.holdings, concurrency, (holding) => analyze(holding.code, portfolio.riskProfile, {
    includeHistory: false,
    horizons: [20, 60],
  }));
  const analysisResults = new Map();
  settled.forEach((result, index) => {
    const code = portfolio.holdings[index].code;
    analysisResults.set(code, result.status === 'fulfilled' ? { code, analysis: result.value } : { code, error: result.reason });
  });
  let candidates = { bond: [], equity: [] };
  try {
    candidates = await getCandidates('both');
  } catch {
    candidates = { bond: [], equity: [] };
  }
  return buildPortfolioAdvice(portfolio, analysisResults, { candidates, now, marketContext });
}

export { MAX_HOLDINGS, TINY_POSITION_VALUE };

