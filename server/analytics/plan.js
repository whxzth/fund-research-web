import { clamp, round } from './math.js';

const PROFILE_DEFAULTS = Object.freeze({
  conservative: { targetWeight: 0.12, maxWeight: 0.2, reserve: 0.35, stopLoss: 0.08, takeProfit: 0.12 },
  balanced: { targetWeight: 0.2, maxWeight: 0.3, reserve: 0.2, stopLoss: 0.12, takeProfit: 0.18 },
  aggressive: { targetWeight: 0.3, maxWeight: 0.4, reserve: 0.1, stopLoss: 0.16, takeProfit: 0.25 },
});

function finite(value, fallback = null) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function addTradingDays(date, days) {
  const value = new Date(String(date) + 'T00:00:00Z');
  if (Number.isNaN(value.getTime())) return null;
  let remaining = Math.max(0, Math.round(days));
  while (remaining > 0) {
    value.setUTCDate(value.getUTCDate() + 1);
    const weekday = value.getUTCDay();
    if (weekday !== 0 && weekday !== 6) remaining -= 1;
  }
  return value.toISOString().slice(0, 10);
}
function forecastFor(forecasts, horizon) {
  return forecasts.find((item) => item.status === 'ready' && item.horizon === horizon)
    || forecasts.find((item) => item.status === 'ready');
}

function scenario(label, tone, probability, expectedReturn, trigger, action, invalidation) {
  return {
    label,
    tone,
    probability: probability === null ? null : round(probability, 3),
    expectedReturn: expectedReturn === null ? null : round(expectedReturn, 4),
    trigger,
    action,
    invalidation,
  };
}

export function buildInvestmentPlan({ fund, metrics, indicators, forecasts, signal, riskProfile = 'balanced', dataStatus }) {
  const profile = PROFILE_DEFAULTS[riskProfile] || PROFILE_DEFAULTS.balanced;
  const latest = finite(fund?.latestAnalysisNav ?? fund?.latestNav ?? metrics?.latestNav);
  const volatility = finite(metrics?.risk?.annualizedVolatility, 0.2);
  const currentDrawdown = finite(metrics?.risk?.currentDrawdown, 0);
  const forecast20 = forecastFor(forecasts, 20);
  const forecast60 = forecastFor(forecasts, 60);
  const confidence = finite(signal?.confidence, finite(forecast20?.confidence, 0));
  const stale = Boolean(dataStatus?.stale);
  const dataBlocked = stale || !latest || !forecast20 || confidence < 0.3;
  const actionCode = dataBlocked ? 'wait' : signal?.action || 'hold';
  const actionLabel = {
    buy: '分批买入',
    accumulate: '小额试仓/分批关注',
    hold: '持有并观察',
    reduce: '分批减仓',
    sell: '优先退出观察',
    wait: '等待数据或条件确认',
  }[actionCode] || '持有并观察';

  const targetWeight = actionCode === 'sell' || actionCode === 'reduce' || actionCode === 'wait'
    ? 0
    : round(clamp(profile.targetWeight * (0.65 + confidence * 0.5) * (volatility > 0.3 ? 0.7 : 1), 0.03, profile.maxWeight), 3);
  const entryLow = latest ? latest * (1 - Math.min(0.12, Math.max(0.02, volatility * 0.35))) : null;
  const entryHigh = latest ? latest * (1 + Math.min(0.04, Math.max(0.01, volatility * 0.12))) : null;
  const stopLoss = latest ? latest * (1 - profile.stopLoss) : null;
  const takeProfit = latest ? latest * (1 + profile.takeProfit) : null;
  const firstBatch = actionCode === 'buy' ? 0.4 : actionCode === 'accumulate' ? 0.2 : 0;
  const secondBatch = actionCode === 'buy' ? 0.35 : actionCode === 'accumulate' ? 0.2 : 0;
  const finalBatch = actionCode === 'buy' ? 0.25 : actionCode === 'accumulate' ? 0.1 : 0;
  const reviewDays = forecast20?.horizon || 20;
  const reviewDate = dataStatus?.asOf ? addTradingDays(dataStatus.asOf, Math.max(7, reviewDays)) : null;
  const upProbability = finite(forecast20?.directionProbability, 0.5);
  const expected20 = finite(forecast20?.expectedReturn, 0);
  const expected60 = finite(forecast60?.expectedReturn, expected20);
  const scenarios = [
    scenario('偏强情景', 'positive', Math.max(upProbability, 0.5), Math.max(expected20, expected60),
      '20/60 日预测同时偏上，且价格保持在 20 日均线之上',
      '按计划完成剩余批次；达到目标收益后将一半仓位移至保护线',
      '跌破 20 日均线并连续两个交易日确认'),
    scenario('基准情景', 'warning', Math.max(0.05, 1 - Math.abs(upProbability - 0.5) * 2), expected20,
      '预测概率接近中性或区间较宽',
      actionCode === 'wait' ? '保持现金，不新增仓位' : '只执行首批，等待下一次复核',
      '数据过期、验证准确率下降或回撤继续扩大'),
    scenario('偏弱情景', 'negative', Math.max(0.05, 1 - upProbability), Math.min(expected20, expected60),
      '跌破 60 日均线、回撤扩大或 20 日预测转为下行',
      '停止补仓；已有仓位按减仓比例执行，直到重新站回确认位',
      `价格低于止损线 ${stopLoss ? stopLoss.toFixed(4) : '--'}`),
  ];

  const productRules = {
    status: 'manual_verification_required',
    instrument: dataStatus?.instrumentType === 'etf' ? 'exchange_traded_fund' : 'open_ended_fund',
    valuation: dataStatus?.instrumentType === 'etf' ? 'intraday_market_price' : 'next_available_nav',
    cutoffTime: 'unknown_until_sales_platform_confirmation',
    confirmationLag: dataStatus?.instrumentType === 'etf' ? 'exchange_execution_and_settlement_rules_apply' : 'nav_confirmation_and_redemption_settlement_are_product_specific',
    requiredChecks: ['申购/赎回状态', '截止时间与净值确认日', '最低金额或限购额度', '持有期与短期赎回费', '到账时间与渠道规则'],
    source: 'official_product_documents_or_sales_platform',
  };
  const warnings = [];
  if (stale) warnings.push(`数据截至 ${dataStatus.asOf || '--'}，超过新鲜度阈值，暂不建议新增仓位。`);
  if (!forecast20) warnings.push('缺少有效的 20 日预测，不能生成完整计划。');
  if (confidence < 0.3) warnings.push('预测验证强度偏低，计划已降级为等待确认。');
  if (volatility > 0.3) warnings.push('年化波动率较高，目标仓位已自动下调。');
  if (currentDrawdown < -0.15) warnings.push('当前处于明显回撤区间，补仓必须分批执行。');
  for (const warning of dataStatus?.quality?.warnings || []) warnings.push(warning);

  return {
    planVersion: 'plan-v1',
    generatedAt: new Date().toISOString(),
    status: dataBlocked ? 'wait' : 'ready',
    action: actionCode,
    actionLabel,
    confidence: round(confidence, 3),
    targetWeight,
    maxWeight: profile.maxWeight,
    cashReserve: profile.reserve,
    reviewDate,
    reviewHorizonDays: reviewDays,
    entry: {
      referencePrice: latest,
      rangeLow: entryLow,
      rangeHigh: entryHigh,
      firstBatchWeight: round(firstBatch * targetWeight, 3),
      secondBatchWeight: round(secondBatch * targetWeight, 3),
      finalBatchWeight: round(finalBatch * targetWeight, 3),
      confirmation: '下一交易日确认；ETF 还需检查盘口价差与折溢价。',
    },
    exits: {
      stopLoss,
      takeProfit,
      reduceAtDrawdown: -profile.stopLoss,
      reduceFraction: actionCode === 'sell' ? 1 : 0.35,
      invalidation: [
        '预测方向连续两次复核转弱',
        '价格跌破 60 日均线并连续两个交易日未收回',
        `单标的仓位超过上限 ${(profile.maxWeight * 100).toFixed(0)}%`,
      ],
    },
    scenarios,
    execution: {
      instrumentType: dataStatus?.instrumentType || fund?.instrumentType || 'fund',
      fundRule: '普通基金按申购截止时间提交，下一可得净值确认；申赎费以实际产品规则为准。',
      etfRule: 'ETF 按实时成交价执行，需检查买卖价差、折溢价、成交量和冲击成本。',
      maxSingleTradeWeight: round(Math.max(firstBatch, 0.2) * targetWeight, 3),
      slippageAssumption: dataStatus?.instrumentType === 'etf' ? 0.002 : 0,
      productRules,
    },
    invalidation: [
      '数据超过 4 个日历日未更新',
      '有效验证样本不足或 Brier 分数明显恶化',
      '市场基准与标的相关性显著下降',
    ],
    warnings: [...new Set(warnings)],
    rationale: signal?.reasons || [],
    model: {
      methodology: 'historical-analog-v2-calibrated',
      forecastHorizons: forecasts.filter((item) => item.status === 'ready').map((item) => item.horizon),
      dataAsOf: dataStatus?.asOf || null,
    },
  };
}

