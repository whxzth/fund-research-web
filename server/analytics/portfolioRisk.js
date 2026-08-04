function finite(value, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function clamp(value, low, high) { return Math.min(high, Math.max(low, value)); }

export function computePortfolioRisk({ holdings = [], analyses = [], cash = 0, shocks = [-0.1, -0.2, 0.1] } = {}) {
  const analysisByCode = new Map(analyses.filter(Boolean).map((item) => [String(item.code || item.fund?.code), item]));
  const positions = holdings.map((holding) => {
    const code = String(holding.code || '').trim();
    const units = Math.max(0, finite(holding.shares));
    const nav = Math.max(0, finite(holding.latestNav, finite(holding.cost)));
    const value = units * nav;
    const analysis = analysisByCode.get(code);
    const volatility = finite(analysis?.metrics?.risk?.annualizedVolatility, null);
    const drawdown = finite(analysis?.metrics?.risk?.currentDrawdown, 0);
    const expectedReturn = finite(analysis?.forecastByHorizon?.[20]?.expectedReturn, finite(analysis?.forecasts?.find?.((item) => item.horizon === 20)?.expectedReturn, 0));
    const requestedTarget = finite(holding.targetWeight, null);
    return { code, name: holding.name || analysis?.fund?.name || code, value, units, nav, volatility, drawdown, expectedReturn, targetWeight: requestedTarget > 0 ? Math.min(1, requestedTarget) : null };
  }).filter((item) => item.code && item.value > 0);
  const availableCash = Math.max(0, finite(cash));
  const invested = positions.reduce((sum, item) => sum + item.value, 0);
  const total = invested + availableCash;
  const enriched = positions.map((item) => ({ ...item, weight: total ? item.value / total : 0 }));
  const concentration = enriched.reduce((sum, item) => sum + item.weight ** 2, 0);
  const weightedVolatility = enriched.reduce((sum, item) => sum + (item.volatility === null ? 0 : item.weight * item.volatility), 0);
  const missingVolatility = enriched.filter((item) => item.volatility === null).map((item) => item.code);
  const weightedExpectedReturn = enriched.reduce((sum, item) => sum + item.weight * item.expectedReturn, 0);
  const dailyVar95 = weightedVolatility ? weightedVolatility * 1.645 / Math.sqrt(252) : null;
  const stress = shocks.map((shock) => {
    const rate = clamp(finite(shock), -1, 1);
    const change = enriched.reduce((sum, item) => sum + item.value * rate, 0);
    return { shock: rate, change, changeRate: total ? change / total : 0, endingValue: total + change };
  });
  const targetPositions = enriched.filter((item) => item.targetWeight !== null);
  const rebalance = targetPositions.length ? targetPositions.map((item) => {
    const targetValue = total * item.targetWeight;
    const deltaValue = targetValue - item.value;
    return { code: item.code, name: item.name, targetWeight: item.targetWeight, currentWeight: item.weight, deltaValue, action: deltaValue > Math.max(1, total * 0.01) ? 'buy' : deltaValue < -Math.max(1, total * 0.01) ? 'sell' : 'hold' };
  }) : [];
  const warnings = [];
  const largest = [...enriched].sort((a, b) => b.weight - a.weight)[0];
  if (largest && largest.weight > 0.35) warnings.push(`单只基金 ${largest.code} 占比 ${(largest.weight * 100).toFixed(1)}%，超过 35% 集中度警戒线`);
  if (concentration > 0.25) warnings.push('组合集中度偏高，建议增加低相关资产或现金储备');
  if (missingVolatility.length) warnings.push(`缺少 ${missingVolatility.length} 只基金的波动率，风险值为部分估算`);
  return {
    asOf: new Date().toISOString(),
    status: missingVolatility.length ? 'partial' : 'ready',
    totalValue: total,
    investedValue: invested,
    cash: availableCash,
    cashWeight: total ? availableCash / total : 0,
    concentration: { herfindahl: concentration, effectivePositions: concentration ? 1 / concentration : 0, largest: largest ? { code: largest.code, weight: largest.weight } : null },
    expectedReturn20: weightedExpectedReturn,
    annualizedVolatility: weightedVolatility || null,
    dailyVar95,
    maxObservedDrawdown: enriched.length ? Math.min(...enriched.map((item) => item.drawdown)) : 0,
    positions: enriched,
    rebalance,
    stress,
    missingVolatility,
    warnings,
  };
}
