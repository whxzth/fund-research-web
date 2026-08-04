import { clamp, round } from './math.js';
import { RISK_PROFILES, getRiskProfile } from './risk.js';

export { RISK_PROFILES };

function technicalScore(indicators) {
  const ma20Gap = indicators.sma20 ? indicators.nav / indicators.sma20 - 1 : 0;
  const ma60Gap = indicators.sma60 ? indicators.nav / indicators.sma60 - 1 : 0;
  const macdScaled = indicators.nav ? indicators.macdHistogram / indicators.nav : 0;
  let score = clamp(ma20Gap / 0.05, -1, 1) * 14;
  score += clamp(ma60Gap / 0.1, -1, 1) * 13;
  score += clamp(macdScaled / 0.006, -1, 1) * 10;
  if (indicators.rsi14 < 30) score += 7;
  if (indicators.rsi14 > 72) score -= 9;
  if (indicators.macdCross === 'bullish') score += 5;
  if (indicators.macdCross === 'bearish') score -= 5;
  return score;
}

function meanConfidence(forecasts) {
  return forecasts.length
    ? forecasts.reduce((sum, forecast) => sum + (forecast.confidence || 0), 0) / forecasts.length
    : 0;
}

export function createSignal({ metrics, indicators, forecasts, riskProfile = 'balanced', dataStatus = null }) {
  const profile = getRiskProfile(riskProfile);
  const ready = forecasts.filter((forecast) => forecast.status === 'ready');
  const horizonWeights = { 5: 0.2, 20: 0.5, 60: 0.3 };
  const forecastScore = ready.reduce((sum, forecast) => {
    const weight = horizonWeights[forecast.horizon] || 0;
    const confidenceWeight = clamp(forecast.confidence ?? 0.15, 0.15, 1);
    const component = (forecast.directionProbability - 0.5) * 80 + clamp(forecast.expectedReturn / 0.12, -1, 1) * 20;
    return sum + weight * confidenceWeight * component;
  }, 0);
  let score = technicalScore(indicators) + forecastScore;
  const cautions = [];
  if (metrics.risk.annualizedVolatility > profile.volatilityLimit) {
    const excess = metrics.risk.annualizedVolatility - profile.volatilityLimit;
    score -= Math.min(24, excess * 90);
    cautions.push(`年化波动率高于${profile.label}风险档参考上限`);
  }
  if (metrics.risk.maximumDrawdown < profile.drawdownLimit) {
    score -= 8;
    cautions.push('历史最大回撤超出当前风险档承受区间');
  }
  if (metrics.risk.currentDrawdown < -0.1) cautions.push('当前仍处于显著回撤区间，应关注修复时长。');
  if (metrics.risk.conditionalValueAtRisk95 !== null && metrics.risk.conditionalValueAtRisk95 < -0.03) {
    cautions.push('历史尾部单日损失偏高，仓位不宜只依据方向信号决定。');
  }
  if (indicators.rsi14 > 72) cautions.push('短期指标偏热，追涨风险上升');
  if (dataStatus?.stale) cautions.push(`数据截至 ${dataStatus.asOf}，已超过新鲜度阈值。`);
  for (const warning of dataStatus?.quality?.warnings || []) cautions.push(warning);

  score = clamp(score, -100, 100);
  const modelConfidence = meanConfidence(ready);
  let action = 'hold';
  if (score >= profile.signalThreshold) action = 'buy';
  else if (score >= 20) action = 'accumulate';
  else if (score <= -profile.signalThreshold) action = 'sell';
  else if (score <= -20) action = 'reduce';
  if (action === 'buy' && ready.length && modelConfidence < 0.42) {
    action = 'accumulate';
    cautions.push('预测验证强度不足，已将买入信号降为分批观察。');
  }
  const labels = { buy: '买入观察', accumulate: '分批关注', hold: '持有/观望', reduce: '考虑减仓', sell: '卖出观察' };
  const strongestForecast = ready.find((item) => item.horizon === 20) || ready[0];
  const reasons = [
    indicators.aboveSma20 ? '分析价格在20日均线上方' : '分析价格在20日均线下方',
    indicators.macdHistogram >= 0 ? 'MACD动能为正' : 'MACD动能为负',
    strongestForecast
      ? `${strongestForecast.horizon}日校准后上涨概率约${round(strongestForecast.directionProbability * 100, 1)}%`
      : '预测样本不足，以技术指标为主',
  ];

  return {
    action,
    label: labels[action],
    score: round(score, 2),
    strength: round(Math.abs(score), 2),
    confidence: round(modelConfidence, 3),
    riskProfile,
    reasons,
    cautions: [...new Set(cautions)],
    executionNote: dataStatus?.instrumentType === 'etf'
      ? 'ETF 信号基于日线收盘价；研究用途的最早可执行点为下一交易时段，实际成交需另计价格、价差和冲击成本。'
      : '信号基于已公布净值；如用于模拟交易，最早按下一交易日可得净值执行。',
    disclaimer: '仅供研究与教育，不构成投资建议、收益承诺或自动交易指令。',
  };
}

// Strictly backward-looking score used by the simulation. It excludes analog outcomes.
export function historicalTechnicalScore(indicator) {
  let score = 0;
  if (indicator.sma20) score += clamp((indicator.nav / indicator.sma20 - 1) / 0.05, -1, 1) * 35;
  if (indicator.sma60) score += clamp((indicator.nav / indicator.sma60 - 1) / 0.1, -1, 1) * 30;
  if (indicator.nav) score += clamp((indicator.macdHistogram / indicator.nav) / 0.006, -1, 1) * 25;
  if (indicator.rsi14 < 30) score += 10;
  if (indicator.rsi14 > 72) score -= 10;
  return clamp(score, -100, 100);
}