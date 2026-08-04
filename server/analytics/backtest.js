import { buildIndicatorSeries } from './indicators.js';
import { maximumDrawdown } from './metrics.js';
import { clamp, mean, round, standardDeviation, yearsBetween } from './math.js';
import { historicalTechnicalScore } from './signal.js';

function xnpv(rate, cashflows) {
  const origin = new Date(`${cashflows[0].date}T00:00:00Z`);
  return cashflows.reduce((sum, cashflow) => {
    const years = (new Date(`${cashflow.date}T00:00:00Z`) - origin) / (365.2425 * 86_400_000);
    return sum + cashflow.amount / (1 + rate) ** years;
  }, 0);
}

export function xirr(cashflows) {
  if (!cashflows.some((item) => item.amount < 0) || !cashflows.some((item) => item.amount > 0)) return null;
  let low = -0.9999;
  let high = 1;
  let lowValue = xnpv(low, cashflows);
  let highValue = xnpv(high, cashflows);
  while (Math.sign(lowValue) === Math.sign(highValue) && high < 1_000_000) {
    high *= 2;
    highValue = xnpv(high, cashflows);
  }
  if (!Number.isFinite(lowValue) || !Number.isFinite(highValue) || Math.sign(lowValue) === Math.sign(highValue)) return null;
  for (let iteration = 0; iteration < 160; iteration += 1) {
    const middle = (low + high) / 2;
    const value = xnpv(middle, cashflows);
    if (Math.abs(value) < 1e-8) return middle;
    if (Math.sign(value) === Math.sign(lowValue)) {
      low = middle;
      lowValue = value;
    } else {
      high = middle;
    }
  }
  return (low + high) / 2;
}

function makeTrade({ type, signal, execution, units, price, fee, score, cash, holdings }) {
  return {
    type,
    typeLabel: type === 'buy' ? '买入' : '卖出',
    signalDate: signal.date,
    executionDate: execution.date,
    executionRule: 'next_trading_day_nav',
    units,
    price,
    grossAmount: units * price,
    fee,
    signalScore: score,
    cashAfter: cash,
    unitsAfter: holdings,
  };
}

function shouldContribute(date, state, dayOfMonth) {
  const month = date.slice(0, 7);
  const day = Number(date.slice(8, 10));
  return state.lastContributionMonth !== month && day >= dayOfMonth;
}

function scheduleSignal(strategy, index, row, indicator, state, options) {
  if (index >= options.lastIndex || state.pending) return;
  if (strategy === 'dca') {
    if (shouldContribute(row.date, state, options.contributionDay)) {
      state.pending = { type: 'buy', date: row.date, score: null, investAllCash: true };
    }
    return;
  }

  const score = historicalTechnicalScore(indicator);
  if (strategy === 'ma_cross') {
    const previous = options.indicators[index - 1];
    if (!previous?.sma20 || !previous?.sma60 || !indicator.sma20 || !indicator.sma60) return;
    if (previous.sma20 <= previous.sma60 && indicator.sma20 > indicator.sma60) {
      state.pending = { type: 'buy', date: row.date, score };
    } else if (previous.sma20 >= previous.sma60 && indicator.sma20 < indicator.sma60) {
      state.pending = { type: 'sell', date: row.date, score };
    }
    return;
  }

  if (index - state.lastSignalIndex < options.rebalanceDays) return;
  if (score >= options.buyThreshold && state.cash > 1) {
    state.pending = { type: 'buy', date: row.date, score };
    state.lastSignalIndex = index;
  } else if (score <= options.sellThreshold && state.units > 0) {
    state.pending = { type: 'sell', date: row.date, score };
    state.lastSignalIndex = index;
  }
}

export function runBacktest(history, input) {
  input = { slippageRate: 0, taxRate: 0, maxPositionWeight: 1, stopLoss: 0, takeProfit: 0, ...input };
  const strategy = input.strategy || 'signal';
  const startIndex = history.findIndex((item) => item.date >= input.startDate);
  let endIndex = history.findLastIndex((item) => item.date <= input.endDate);
  if (startIndex < 0 || endIndex < 0 || endIndex - startIndex < 40) {
    throw new RangeError('Backtest range must contain at least 40 trading days');
  }
  endIndex = Math.min(endIndex, history.length - 1);
  const indicators = buildIndicatorSeries(history);
  const initialCash = input.initialCash;
  const state = {
    cash: initialCash,
    units: 0,
    pending: null,
    lastSignalIndex: -Infinity,
    lastContributionMonth: null,
    lastEntryPrice: null,
  };
  const options = {
    ...input,
    indicators,
    lastIndex: endIndex,
  };
  const trades = [];
  const equityCurve = [];
  const cashflows = [{ date: history[startIndex].date, amount: -initialCash }];
  let contributed = initialCash;
  let totalFees = 0;
  let totalSlippage = 0;
  let totalTaxes = 0;
  let previousValue = null;
  let twrGrowth = 1;

  for (let index = startIndex; index <= endIndex; index += 1) {
    const row = history[index];
    let externalContribution = 0;
    if (input.recurringContribution > 0 && shouldContribute(row.date, state, input.contributionDay)) {
      externalContribution = input.recurringContribution;
      state.cash += externalContribution;
      contributed += externalContribution;
      state.lastContributionMonth = row.date.slice(0, 7);
      cashflows.push({ date: row.date, amount: -externalContribution });
    }

    if (state.pending) {
      const signal = state.pending;
      if (signal.type === 'buy' && state.cash > 0) {
        const allocation = signal.investAllCash ? 1 : input.tradeFraction;
        const portfolioValueBefore = state.cash + state.units * row.nav;
        const maxHoldingValue = portfolioValueBefore * input.maxPositionWeight;
        const remainingCapacity = Math.max(0, maxHoldingValue - state.units * row.nav);
        const budget = Math.min(state.cash * allocation, remainingCapacity || state.cash * allocation);
        const executionPrice = row.nav * (1 + input.slippageRate);
        const units = budget / (executionPrice * (1 + input.feeRate));
        const gross = units * executionPrice;
        const fee = gross * input.feeRate;
        totalSlippage += units * row.nav * input.slippageRate;
        state.cash = Math.max(0, state.cash - gross - fee);
        state.units += units;
        state.lastEntryPrice = executionPrice;
        totalFees += fee;
        trades.push(makeTrade({ type: 'buy', signal, execution: row, units, price: executionPrice, fee, score: signal.score, cash: state.cash, holdings: state.units }));
      } else if (signal.type === 'sell' && state.units > 0) {
        const units = state.units * input.tradeFraction;
        const executionPrice = row.nav * (1 - input.slippageRate);
        const gross = units * executionPrice;
        const fee = gross * input.feeRate;
        const tax = gross * input.taxRate;
        state.units = Math.max(0, state.units - units);
        state.cash += gross - fee - tax;
        totalFees += fee;
        totalTaxes += tax;
        totalSlippage += units * row.nav * input.slippageRate;
        trades.push({ ...makeTrade({ type: 'sell', signal, execution: row, units, price: executionPrice, fee, score: signal.score, cash: state.cash, holdings: state.units }), tax });
      }
      state.pending = null;
    }

    const portfolioValue = state.cash + state.units * row.nav;
    if (previousValue !== null && previousValue > 0) {
      twrGrowth *= (portfolioValue - externalContribution) / previousValue;
    }
    equityCurve.push({
      date: row.date,
      nav: row.nav,
      portfolioValue,
      cash: state.cash,
      holdingsValue: state.units * row.nav,
      units: state.units,
      externalContribution,
    });
    previousValue = portfolioValue;
    if (state.units > 0 && state.lastEntryPrice) {
      const stopHit = input.stopLoss > 0 && row.nav <= state.lastEntryPrice * (1 - input.stopLoss);
      const targetHit = input.takeProfit > 0 && row.nav >= state.lastEntryPrice * (1 + input.takeProfit);
      if ((stopHit || targetHit) && !state.pending) state.pending = { type: 'sell', date: row.date, score: null, reason: stopHit ? 'stop_loss' : 'take_profit' };
    }
    scheduleSignal(strategy, index, row, indicators[index], state, options);
  }

  const finalValue = equityCurve.at(-1).portfolioValue;
  cashflows.push({ date: equityCurve.at(-1).date, amount: finalValue });
  const timeWeightedReturn = twrGrowth - 1;
  const years = yearsBetween(equityCurve[0].date, equityCurve.at(-1).date);
  const dailyReturns = equityCurve.slice(1).map((item, index) => {
    const previous = equityCurve[index].portfolioValue;
    return previous > 0 ? (item.portfolioValue - item.externalContribution) / previous - 1 : 0;
  });
  const volatility = (standardDeviation(dailyReturns) || 0) * Math.sqrt(252);
  const annualizedTwr = years > 0 && timeWeightedReturn > -1 ? (1 + timeWeightedReturn) ** (1 / years) - 1 : null;
  const curveForDrawdown = equityCurve.map((item) => ({ date: item.date, nav: item.portfolioValue }));
  const drawdown = maximumDrawdown(curveForDrawdown);
  const benchmarkReturn = history[endIndex].nav / history[startIndex].nav - 1;
  const averageDaily = mean(dailyReturns) || 0;

  return {
    strategy,
    strategyLabel: strategy === 'dca' ? '定期投入' : strategy === 'ma_cross' ? '均线交叉' : '趋势信号',
    period: {
      requestedStart: input.startDate,
      requestedEnd: input.endDate,
      actualStart: history[startIndex].date,
      actualEnd: history[endIndex].date,
      tradingDays: equityCurve.length,
    },
    assumptions: {
      signalTiming: '使用当日公布净值生成信号，下一交易日净值成交',
      navTreatment: '使用累计净值作为含分红再投资的总回报代理',
      feeRate: input.feeRate,
      slippage: input.slippageRate,
      taxes: input.taxRate,
      maxPositionWeight: input.maxPositionWeight,
      stopLoss: input.stopLoss,
      takeProfit: input.takeProfit,
    },
    performance: {
      initialCash,
      totalContributed: contributed,
      finalValue,
      netProfit: finalValue - contributed,
      simpleReturnOnContributions: contributed > 0 ? finalValue / contributed - 1 : null,
      moneyWeightedReturn: xirr(cashflows),
      timeWeightedReturn,
      annualizedTimeWeightedReturn: annualizedTwr,
      annualizedVolatility: volatility,
      sharpe: volatility > 0 ? (averageDaily * 252 - 0.015) / volatility : null,
      maximumDrawdown: drawdown.value,
      maximumDrawdownPeakDate: drawdown.peakDate,
      maximumDrawdownTroughDate: drawdown.troughDate,
      benchmarkBuyAndHoldReturn: benchmarkReturn,
      excessVsBuyAndHold: timeWeightedReturn - benchmarkReturn,
      totalFees,
      totalSlippage,
      totalTaxes,
      tradeCount: trades.length,
    },
    trades,
    equityCurve,
    cashflows,
    disclaimer: '历史回测不代表未来表现；结果未包含申购确认延迟、限购、赎回到账时间和真实费率差异。',
  };
}



