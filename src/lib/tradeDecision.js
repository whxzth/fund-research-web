import { percentFromRatio } from './numeric.js';

const CODE_PATTERN = /^\d{6}$/;

export const DECISION_PERIODS = Object.freeze({
  ultra: { label: '超短线', horizon: 5, buyThreshold: 60, sellThreshold: 40, targetScale: 0.45, entryFraction: 0.25, reduceFraction: 0.25, buyLabel: '超短线小额试仓' },
  short: { label: '短线', horizon: 20, buyThreshold: 56, sellThreshold: 44, targetScale: 0.75, entryFraction: 0.35, reduceFraction: 0.35, buyLabel: '短线分批买入' },
  medium: { label: '中线', horizon: 60, buyThreshold: 55, sellThreshold: 45, targetScale: 1, entryFraction: 0.35, reduceFraction: 0.5, buyLabel: '中线分批布局' },
  long: { label: '长线', horizon: 252, buyThreshold: 54, sellThreshold: 46, targetScale: 1.1, entryFraction: 0.25, reduceFraction: 0.35, buyLabel: '长线定投或分批布局' },
});

function finite(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function money(value) {
  return Math.floor(Math.max(0, value) * 100) / 100;
}

function shares(value) {
  return Math.floor(Math.max(0, value) * 100) / 100;
}

function normalizedProbability(forecast) {
  const normalized = finite(forecast?.probabilityUp);
  return normalized ?? percentFromRatio(forecast?.directionProbability);
}

function horizonOutlook(forecast, profile) {
  const probabilityUp = normalizedProbability(forecast);
  const confidence = finite(forecast?.confidenceValue ?? forecast?.confidence);
  const expectedReturn = finite(forecast?.expectedReturn);
  if (probabilityUp === null || (confidence !== null && confidence < 0.3) || (forecast?.status && forecast.status !== 'ready')) {
    return { code: 'unavailable', label: '证据不足', probabilityUp, confidence, expectedReturn };
  }
  if (probabilityUp >= profile.buyThreshold && (expectedReturn === null || expectedReturn > 0)) {
    return { code: 'bullish', label: '偏多', probabilityUp, confidence, expectedReturn };
  }
  if (probabilityUp <= profile.sellThreshold && (expectedReturn === null || expectedReturn < 0)) {
    return { code: 'bearish', label: '偏弱', probabilityUp, confidence, expectedReturn };
  }
  return { code: 'neutral', label: '中性', probabilityUp, confidence, expectedReturn };
}

function resolvedAction(plan, outlook, currentShares, profile) {
  if (plan?.status !== 'ready') return 'wait';
  const baseAction = plan.action || 'hold';
  if (baseAction === 'sell' || baseAction === 'reduce') return baseAction;
  if (outlook.code === 'unavailable') return 'wait';
  if (outlook.code === 'bearish') return currentShares > 0 ? 'reduce' : 'wait';
  if (outlook.code === 'bullish') return ['ultra', 'long'].includes(profile.key) ? 'accumulate' : 'buy';
  return 'hold';
}

export function parseFundCodes(value, maximum = 50) {
  const tokens = String(value || '').split(/[,，;；\s]+/).map((item) => item.trim()).filter(Boolean);
  const valid = tokens.filter((item) => CODE_PATTERN.test(item));
  const invalid = tokens.filter((item) => !CODE_PATTERN.test(item));
  const codes = [...new Set(valid)];
  return {
    codes: codes.slice(0, maximum),
    invalid,
    overflow: Math.max(0, codes.length - maximum),
    duplicateCount: valid.length - codes.length,
  };
}

function holdingValue(holding, fallbackPrice = null) {
  const holdingShares = finite(holding?.shares) ?? 0;
  const price = finite(fallbackPrice) ?? finite(holding?.latestNav) ?? finite(holding?.cost);
  return price === null ? 0 : holdingShares * price;
}

function operationCommand(operation) {
  if (operation.action === 'subscribe') return `申购 ${operation.estimatedAmount.toFixed(2)} 元`;
  if (operation.action === 'buy-etf') return `买入资金上限 ${operation.estimatedAmount.toFixed(2)} 元`;
  if (operation.action === 'redeem') return `赎回 ${operation.estimatedShares.toFixed(2)} 份（约 ${operation.estimatedAmount.toFixed(2)} 元）`;
  if (operation.action === 'sell-etf') return `卖出 ${operation.estimatedShares.toFixed(2)} 份（约 ${operation.estimatedAmount.toFixed(2)} 元）`;
  return operation.label;
}

export function buildTradeDecisions({ items = [], holdings = [], tradeBudget = 0, decisionPeriod = 'short' } = {}) {
  const selectedProfile = DECISION_PERIODS[decisionPeriod] || DECISION_PERIODS.short;
  const profile = { ...selectedProfile, key: DECISION_PERIODS[decisionPeriod] ? decisionPeriod : 'short' };
  const budget = Math.max(0, finite(tradeBudget) ?? 0);
  const itemMap = new Map(items.map((item) => [String(item.code), item]));
  const holdingMap = new Map(holdings.map((holding) => [String(holding.code), holding]));
  const investedValue = holdings.reduce((sum, holding) => sum + holdingValue(holding, itemMap.get(String(holding.code))?.latestNav), 0);
  const totalAssets = investedValue + budget;

  const provisional = items.map((item) => {
    const code = String(item.code);
    const holding = holdingMap.get(code);
    const currentShares = finite(holding?.shares) ?? 0;
    const price = finite(item.latestNav) ?? finite(holding?.latestNav) ?? finite(holding?.cost);
    const currentValue = price === null ? null : currentShares * price;
    const plan = item.plan || {};
    const outlook = horizonOutlook(item.forecast, profile);
    const action = resolvedAction(plan, outlook, currentShares, profile);
    const baseAction = plan.action || 'hold';
    const isEtf = item.instrumentType === 'etf';
    const baseTargetWeight = finite(plan.targetWeight) ?? 0;
    const maxWeight = finite(plan.maxWeight) ?? 1;
    const targetWeight = action === 'sell' || action === 'reduce' || action === 'wait'
      ? 0
      : Math.min(maxWeight, baseTargetWeight * profile.targetScale);
    const targetValue = totalAssets * targetWeight;
    const currentWeight = totalAssets > 0 && currentValue !== null ? currentValue / totalAssets : null;
    const buyAction = action === 'buy' || action === 'accumulate';
    const sellAction = action === 'sell' || action === 'reduce';
    const plannedBatchWeight = finite(plan.entry?.firstBatchWeight) ?? 0;
    const batchWeight = plannedBatchWeight > 0
      ? plannedBatchWeight * profile.targetScale
      : targetWeight * profile.entryFraction;
    const buyGap = currentValue === null ? 0 : Math.max(0, targetValue - currentValue);
    const requestedBuy = buyAction && price !== null ? Math.min(buyGap, batchWeight * totalAssets) : 0;
    const sellFraction = action === 'sell'
      ? 1
      : baseAction === 'reduce' ? finite(plan.exits?.reduceFraction) ?? 0.35 : profile.reduceFraction;
    const sellShares = sellAction && currentShares > 0 ? shares(currentShares * sellFraction) : 0;
    const sellAmount = price === null ? 0 : money(sellShares * price);

    let operation;
    if (sellShares > 0) {
      operation = {
        action: isEtf ? 'sell-etf' : 'redeem',
        label: action === 'sell' ? '退出当前持仓' : `${profile.label}减仓并保留观察仓`,
        estimatedAmount: sellAmount,
        estimatedShares: sellShares,
        fraction: sellFraction,
      };
    } else if (sellAction) {
      operation = { action: 'wait', label: '不新开仓，无需卖出', estimatedAmount: 0, estimatedShares: 0, fraction: 0 };
    } else if (buyAction && requestedBuy > 0) {
      operation = { action: isEtf ? 'buy-etf' : 'subscribe', label: profile.buyLabel, estimatedAmount: 0, estimatedShares: 0, fraction: 0 };
    } else if (buyAction) {
      operation = { action: 'hold', label: currentValue ? '已达到本周期目标仓位' : '估值不足，暂不提交', estimatedAmount: 0, estimatedShares: 0, fraction: 0 };
    } else if (action === 'hold') {
      operation = { action: 'hold', label: currentShares > 0 ? `${profile.label}继续持有，不追加` : `${profile.label}暂不买入`, estimatedAmount: 0, estimatedShares: 0, fraction: 0 };
    } else {
      operation = { action: 'wait', label: `${profile.label}等待数据或信号确认`, estimatedAmount: 0, estimatedShares: 0, fraction: 0 };
    }

    const probabilityText = outlook.probabilityUp === null ? '上涨概率不可用' : `上涨概率 ${outlook.probabilityUp.toFixed(1)}%`;
    const cycleTrigger = `${profile.label}（${profile.horizon}个交易日）${probabilityText}，结论${outlook.label}`;
    const warnings = [...(plan.warnings || []), ...(item.signal?.cautions || [])];
    if (profile.key === 'ultra' && !isEtf) warnings.unshift('普通开放式基金不适合频繁超短线交易，需重点核对短期赎回费与净值确认时间。');

    return {
      ...item,
      price,
      horizonDecision: { ...outlook, outlookLabel: outlook.label, key: profile.key, label: profile.label, horizon: profile.horizon },
      position: { currentShares, currentValue, currentWeight, targetValue, targetWeight },
      requestedBuy,
      operation,
      trigger: buyAction
        ? `${cycleTrigger}；${plan.entry?.confirmation || '下一交易日确认后执行'}`
        : sellAction ? `${cycleTrigger}；${(plan.rationale || item.signal?.reasons || []).slice(0, 1).join('') || '风险信号保持有效'}` : cycleTrigger,
      invalidation: [
        outlook.code === 'bullish' ? `${profile.label}上涨概率回落到 ${profile.buyThreshold}% 以下` : null,
        outlook.code === 'bearish' ? `${profile.label}上涨概率回升到 ${profile.sellThreshold}% 以上` : null,
        ...(plan.invalidation || plan.exits?.invalidation || []),
      ].filter(Boolean).slice(0, 2),
      levels: {
        entryLow: finite(plan.entry?.rangeLow),
        entryHigh: finite(plan.entry?.rangeHigh),
        stopLoss: finite(plan.exits?.stopLoss),
        takeProfit: finite(plan.exits?.takeProfit),
      },
      warnings: [...new Set(warnings)].slice(0, 4),
    };
  });

  const requestedTotal = provisional.reduce((sum, item) => sum + item.requestedBuy, 0);
  const scale = requestedTotal > 0 ? Math.min(1, budget / requestedTotal) : 0;
  let plannedBuyAmount = 0;
  provisional.forEach((item) => {
    if (['subscribe', 'buy-etf'].includes(item.operation.action)) {
      const amount = money(item.requestedBuy * scale);
      item.operation.estimatedAmount = amount;
      item.operation.estimatedShares = item.price ? shares(amount / item.price) : 0;
      if (amount <= 0) {
        item.operation.action = 'wait';
        item.operation.label = '本次可用资金不足，暂不提交';
      }
      plannedBuyAmount += amount;
    }
    item.operation.command = operationCommand(item.operation);
    delete item.requestedBuy;
  });

  const priority = { redeem: 0, 'sell-etf': 0, subscribe: 1, 'buy-etf': 1, hold: 2, wait: 3 };
  provisional.sort((left, right) => (priority[left.operation.action] ?? 4) - (priority[right.operation.action] ?? 4)
    || (finite(right.score) ?? -Infinity) - (finite(left.score) ?? -Infinity));
  const plannedRedemptionValue = provisional.reduce((sum, item) => (
    ['redeem', 'sell-etf'].includes(item.operation.action) ? sum + item.operation.estimatedAmount : sum
  ), 0);

  return {
    period: { key: profile.key, label: profile.label, horizon: profile.horizon },
    items: provisional,
    summary: {
      analyzed: provisional.length,
      buy: provisional.filter((item) => ['subscribe', 'buy-etf'].includes(item.operation.action)).length,
      sell: provisional.filter((item) => ['redeem', 'sell-etf'].includes(item.operation.action)).length,
      hold: provisional.filter((item) => item.operation.action === 'hold').length,
      wait: provisional.filter((item) => item.operation.action === 'wait').length,
    },
    account: {
      investedValue: money(investedValue),
      tradeBudget: money(budget),
      totalAssets: money(totalAssets),
      plannedBuyAmount: money(plannedBuyAmount),
      remainingBudget: money(budget - plannedBuyAmount),
      plannedRedemptionValue: money(plannedRedemptionValue),
    },
  };
}