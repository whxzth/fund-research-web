import { mean, round, standardDeviation } from './math.js';

export const CROSS_MARKET_LINKS = Object.freeze([
  Object.freeze({ usId: 'NVDA', aId: 'STAR50', theme: '人工智能、算力与半导体', proxyBasis: '科创50作为境内科技成长宽基代理' }),
  Object.freeze({ usId: 'TSLA', aId: 'CHINEXT', theme: '新能源汽车与成长制造', proxyBasis: '创业板指作为境内成长制造宽基代理' }),
  Object.freeze({ usId: 'AAPL', aId: 'CSI300', theme: '消费电子与大型制造', proxyBasis: '沪深300作为境内大型龙头宽基代理' }),
  Object.freeze({ usId: 'MSFT', aId: 'STAR50', theme: '云计算、软件与人工智能', proxyBasis: '科创50作为境内科技成长宽基代理' }),
  Object.freeze({ usId: 'AMZN', aId: 'CSI300', theme: '云服务、消费与物流', proxyBasis: '沪深300作为境内大型龙头宽基代理' }),
]);

function finite(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function orderedHistory(history) {
  if (!Array.isArray(history)) return [];
  const rows = history.map((row) => ({ date: String(row?.date || ''), close: finite(row?.close ?? row?.nav) }))
    .filter((row) => /^\d{4}-\d{2}-\d{2}$/.test(row.date) && row.close !== null && row.close > 0)
    .sort((left, right) => left.date.localeCompare(right.date));
  return [...new Map(rows.map((row) => [row.date, row])).values()];
}

export function dailyReturns(history) {
  const rows = orderedHistory(history);
  return rows.slice(1).map((row, index) => ({
    date: row.date,
    value: row.close / rows[index].close - 1,
  })).filter((row) => Number.isFinite(row.value));
}

export function pearsonCorrelation(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length || left.length < 3) return null;
  const pairs = left.map((value, index) => [finite(value), finite(right[index])]).filter(([x, y]) => x !== null && y !== null);
  if (pairs.length < 3) return null;
  const xValues = pairs.map(([x]) => x);
  const yValues = pairs.map(([, y]) => y);
  const xMean = mean(xValues);
  const yMean = mean(yValues);
  const xDeviation = standardDeviation(xValues);
  const yDeviation = standardDeviation(yValues);
  if (!xDeviation || !yDeviation) return null;
  const covariance = pairs.reduce((sum, [x, y]) => sum + (x - xMean) * (y - yMean), 0) / (pairs.length - 1);
  return covariance / (xDeviation * yDeviation);
}

function regressionSlope(pairs) {
  if (pairs.length < 3) return null;
  const xMean = mean(pairs.map((pair) => pair.usReturn));
  const yMean = mean(pairs.map((pair) => pair.aReturn));
  const denominator = pairs.reduce((sum, pair) => sum + (pair.usReturn - xMean) ** 2, 0);
  if (!denominator) return null;
  return pairs.reduce((sum, pair) => sum + (pair.usReturn - xMean) * (pair.aReturn - yMean), 0) / denominator;
}

function latestStrictlyBefore(rows, date) {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (rows[middle].date < date) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

// lag=0 pairs an A-share close with the most recent US close that was already
// complete before that A-share session. Same-date US closes are deliberately
// excluded because they occur after the A-share market has closed.
export function alignLaggedReturns(usHistory, aHistory, lag = 0) {
  if (!Number.isInteger(lag) || lag < 0 || lag > 20) throw new RangeError('lag must be an integer between 0 and 20');
  const usReturns = dailyReturns(usHistory);
  const aReturns = dailyReturns(aHistory);
  const pairs = [];
  const usedSourceIndices = new Set();
  for (const aPoint of aReturns) {
    const latestAvailable = latestStrictlyBefore(usReturns, aPoint.date);
    const sourceIndex = latestAvailable - lag;
    if (sourceIndex < 0 || usedSourceIndices.has(sourceIndex)) continue;
    usedSourceIndices.add(sourceIndex);
    const usPoint = usReturns[sourceIndex];
    pairs.push({
      usDate: usPoint.date,
      aDate: aPoint.date,
      usReturn: usPoint.value,
      aReturn: aPoint.value,
      lag,
    });
  }
  return pairs;
}

function strengthLabel(correlation, samples) {
  const value = Math.abs(correlation || 0);
  if (samples >= 80 && value >= 0.35) return '较强但仍需验证';
  if (samples >= 50 && value >= 0.2) return '中等';
  return '较弱';
}

function splitSample(pairs, calibrationFraction) {
  const split = Math.max(3, Math.min(pairs.length - 3, Math.floor(pairs.length * calibrationFraction)));
  return { calibration: pairs.slice(0, split), validation: pairs.slice(split) };
}

function sampleStats(pairs) {
  const correlation = pearsonCorrelation(pairs.map((pair) => pair.usReturn), pairs.map((pair) => pair.aReturn));
  return {
    samples: pairs.length,
    correlation: round(correlation, 4),
    slope: round(regressionSlope(pairs), 4),
    startDate: pairs[0]?.usDate || null,
    endDate: pairs.at(-1)?.aDate || null,
  };
}

export function calibrateLeadLag(usHistory, aHistory, {
  maxLag = 4,
  minimumSamples = 45,
  window = 180,
  calibrationFraction = 0.7,
} = {}) {
  if (!Number.isInteger(maxLag) || maxLag < 0 || maxLag > 10) throw new RangeError('maxLag must be between 0 and 10');
  if (!Number.isInteger(minimumSamples) || minimumSamples < 20 || minimumSamples > 500) throw new RangeError('minimumSamples must be between 20 and 500');
  if (!Number.isInteger(window) || window < minimumSamples || window > 1_500) throw new RangeError('window must be between minimumSamples and 1500');
  if (!Number.isFinite(calibrationFraction) || calibrationFraction < 0.5 || calibrationFraction > 0.85) throw new RangeError('calibrationFraction must be between 0.5 and 0.85');

  const candidates = [];
  for (let lag = 0; lag <= maxLag; lag += 1) {
    const pairs = alignLaggedReturns(usHistory, aHistory, lag).slice(-window);
    if (pairs.length < minimumSamples) continue;
    const split = splitSample(pairs, calibrationFraction);
    if (split.calibration.length < 15 || split.validation.length < 8) continue;
    const calibration = sampleStats(split.calibration);
    const validation = sampleStats(split.validation);
    candidates.push({ lag, pairs, calibration, validation });
  }
  if (!candidates.length) {
    return {
      status: 'insufficient-data',
      reason: `有效的历史配对少于 ${minimumSamples} 个`,
      testedLags: maxLag + 1,
    };
  }
  candidates.sort((left, right) => (right.calibration.correlation ?? -Infinity) - (left.calibration.correlation ?? -Infinity));
  const best = candidates[0];
  const sameDirection = best.calibration.correlation !== null
    && best.validation.correlation !== null
    && Math.sign(best.calibration.correlation) === Math.sign(best.validation.correlation);
  const stable = sameDirection && best.calibration.correlation > 0.1 && best.validation.correlation > 0.1;
  return {
    status: 'ready',
    lag: best.lag,
    lagDefinition: best.lag === 0
      ? '最近一个已完成美股收盘对应下一可交易A股日'
      : `在最近已完成美股收盘基础上再滞后 ${best.lag} 个美股交易日`,
    calibration: best.calibration,
    validation: best.validation,
    stability: stable ? 'direction-stable' : 'not-confirmed',
    strength: strengthLabel(best.validation.correlation, best.validation.samples),
    candidateLags: candidates.map((item) => ({
      lag: item.lag,
      calibrationCorrelation: item.calibration.correlation,
      validationCorrelation: item.validation.correlation,
      samples: item.pairs.length,
    })),
    noLookahead: true,
  };
}

export function latestOpportunity(usHistory, aHistory, model, minimumMove) {
  const usReturns = dailyReturns(usHistory);
  const aReturns = dailyReturns(aHistory);
  const usLatest = usReturns.at(-1);
  const aLatest = aReturns.at(-1);
  if (!usLatest || !aLatest) return { status: 'unavailable', direction: 'unavailable', reason: '缺少最新完整日线' };
  const pending = usLatest.date >= aLatest.date;
  const stable = model.stability === 'direction-stable';
  const immediateWindow = model.lag === 0;
  const slope = finite(model.calibration?.slope);
  const expectedProxyReturn = immediateWindow && stable && slope !== null ? slope * usLatest.value : null;
  let direction = 'neutral';
  let reason = '没有新的美股完整收盘领先于A股最新收盘';
  if (pending && !immediateWindow) {
    direction = 'unconfirmed';
    reason = `历史最优关系还需等待 ${model.lag} 个美股交易日的滞后窗口，不生成下一A股日跟涨结论`;
  } else if (pending && stable && Math.abs(usLatest.value) >= minimumMove) {
    direction = expectedProxyReturn >= 0 ? 'watch-up' : 'watch-down';
    reason = `存在尚未由下一A股完整交易日确认的美股变动，历史方向关系${model.strength}`;
  } else if (pending && !stable) {
    direction = 'unconfirmed';
    reason = '存在时间窗口，但样本外相关方向未稳定，不生成跟涨结论';
  } else if (pending) {
    reason = '最新美股变动未达到观察阈值';
  }
  return {
    status: 'ready',
    direction,
    pendingAConfirmation: pending,
    usAsOf: usLatest.date,
    aAsOf: aLatest.date,
    usMove: round(usLatest.value, 4),
    expectedProxyReturn: round(expectedProxyReturn, 4),
    reason,
  };
}

export function evaluateLeadLagPair(usInstrument, aInstrument, linkage, options = {}) {
  if (!usInstrument?.history?.length || !aInstrument?.history?.length) {
    return {
      status: 'unavailable',
      ticker: usInstrument?.ticker || linkage.usId,
      proxyCode: aInstrument?.code || linkage.aId,
      theme: linkage.theme,
      reason: '美股或A股代理的完整日线不可用',
    };
  }
  const model = calibrateLeadLag(usInstrument.history, aInstrument.history, options);
  if (model.status !== 'ready') {
    return {
      ...model,
      ticker: usInstrument.ticker,
      usName: usInstrument.name,
      proxyCode: aInstrument.code,
      proxyName: aInstrument.name,
      theme: linkage.theme,
      proxyBasis: linkage.proxyBasis,
      source: { us: usInstrument.source, aShare: aInstrument.source },
    };
  }
  const opportunity = latestOpportunity(usInstrument.history, aInstrument.history, model, options.minimumMove ?? 0.01);
  return {
    status: 'ready',
    ticker: usInstrument.ticker,
    usName: usInstrument.name,
    proxyCode: aInstrument.code,
    proxyName: aInstrument.name,
    theme: linkage.theme,
    proxyBasis: linkage.proxyBasis,
    asOf: { us: usInstrument.asOf, aShare: aInstrument.asOf },
    model,
    opportunity,
    confirmationConditions: [
      `下一完整A股交易日${aInstrument.name}收盘方向与模型方向一致`,
      '美股对应标的下一完整交易日未反向回吐本次主要变动',
    ],
    invalidationConditions: [
      `连续两个完整A股交易日${aInstrument.name}仍未出现方向确认`,
      '样本外相关方向转负或任一市场数据超过新鲜度阈值',
    ],
    source: { us: usInstrument.source, aShare: aInstrument.source },
    causalClaim: false,
    disclaimer: '相关和滞后关系仅用于历史标定，不证明因果，也不保证A股跟涨或跟跌。',
  };
}

export function buildLeadLagOpportunities(marketData, options = {}) {
  const usById = new Map((marketData?.usLeaders || []).map((item) => [item.id, item]));
  const aById = new Map((marketData?.aShareIndices || []).map((item) => [item.id, item]));
  const items = CROSS_MARKET_LINKS.map((linkage) => evaluateLeadLagPair(usById.get(linkage.usId), aById.get(linkage.aId), linkage, options));
  items.sort((left, right) => {
    const rank = { 'watch-up': 0, 'watch-down': 1, unconfirmed: 2, neutral: 3, unavailable: 4 };
    return (rank[left.opportunity?.direction || 'unavailable'] ?? 5) - (rank[right.opportunity?.direction || 'unavailable'] ?? 5);
  });
  return {
    generatedAt: marketData?.generatedAt || new Date().toISOString(),
    status: items.every((item) => item.status === 'unavailable')
      ? 'unavailable'
      : items.some((item) => item.status !== 'ready') ? 'partial' : 'ready',
    items,
    methodology: {
      completedBarsOnly: true,
      sameDateUsCloseExcludedFromSameDateAShare: true,
      calibration: '前段样本选择滞后阶数，后段样本单独验证相关方向',
      causalClaim: false,
    },
    disclaimer: '跨市场结果是基于宽基代理的历史相关性观察，不是因果预测；必须等待A股自身价格确认。',
  };
}

