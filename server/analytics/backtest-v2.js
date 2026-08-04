import { runBacktest as runStrategyBacktest, xirr } from './backtest.js';
import { maximumDrawdown } from './metrics.js';
import { mean, standardDeviation, yearsBetween } from './math.js';

function contributionAdjustedCurve(curve) {
  let previousValue = null;
  let growth = 1;
  return curve.map((item) => {
    if (previousValue !== null && previousValue > 0) {
      growth *= (item.portfolioValue - item.externalContribution) / previousValue;
    }
    previousValue = item.portfolioValue;
    return { ...item, twrIndex: growth };
  });
}

function correctDrawdown(result) {
  const equityCurve = contributionAdjustedCurve(result.equityCurve);
  const drawdown = maximumDrawdown(equityCurve.map((item) => ({ date: item.date, nav: item.twrIndex })));
  return {
    ...result,
    performance: {
      ...result.performance,
      maximumDrawdown: drawdown.value,
      maximumDrawdownPeakDate: drawdown.peakDate,
      maximumDrawdownTroughDate: drawdown.troughDate,
    },
    equityCurve,
  };
}

function shouldStartMonth(date, lastMonth, dayOfMonth) {
  return date.slice(0, 7) !== lastMonth && Number(date.slice(8, 10)) >= dayOfMonth;
}

function monthlyBacktest(history, input) {
  const startIndex = history.findIndex((item) => item.date >= input.startDate);
  const endIndex = history.findLastIndex((item) => item.date <= input.endDate);
  if (startIndex < 0 || endIndex < 0 || endIndex - startIndex < 40) {
    throw new RangeError('Backtest range must contain at least 40 trading days');
  }

  let cash = input.initialCash;
  let units = 0;
  let pendingSignal = null;
  let lastContributionMonth = null;
  let lastSignalMonth = null;
  let totalContributed = input.initialCash;
  let totalFees = 0;
  let totalSlippage = 0;
  let totalTaxes = 0;
  const trades = [];
  const equityCurve = [];
  const cashflows = [{ date: history[startIndex].date, amount: -input.initialCash }];

  for (let index = startIndex; index <= endIndex; index += 1) {
    const row = history[index];
    let externalContribution = 0;
    if (input.recurringContribution > 0 && shouldStartMonth(row.date, lastContributionMonth, input.contributionDay)) {
      externalContribution = input.recurringContribution;
      cash += externalContribution;
      totalContributed += externalContribution;
      lastContributionMonth = row.date.slice(0, 7);
      cashflows.push({ date: row.date, amount: -externalContribution });
    }

    if (pendingSignal && cash > 0) {
      const executionPrice = row.nav * (1 + (input.slippageRate || 0));
      const unitsBought = cash / (executionPrice * (1 + input.feeRate));
      const grossAmount = unitsBought * executionPrice;
      const fee = grossAmount * input.feeRate;
      totalSlippage += unitsBought * row.nav * (input.slippageRate || 0);
      cash = Math.max(0, cash - grossAmount - fee);
      units += unitsBought;
      totalFees += fee;
      trades.push({
        type: 'buy',
        typeLabel: '买入',
        signalDate: pendingSignal.date,
        executionDate: row.date,
        executionRule: 'next_trading_day_nav',
        units: unitsBought,
        price: executionPrice,
        grossAmount,
        fee,
        signalScore: null,
        cashAfter: cash,
        unitsAfter: units,
      });
      pendingSignal = null;
    }

    equityCurve.push({
      date: row.date,
      nav: row.nav,
      portfolioValue: cash + units * row.nav,
      cash,
      holdingsValue: units * row.nav,
      units,
      externalContribution,
    });

    if (index < endIndex && shouldStartMonth(row.date, lastSignalMonth, input.contributionDay)) {
      pendingSignal = { date: row.date };
      lastSignalMonth = row.date.slice(0, 7);
    }
  }

  const adjustedCurve = contributionAdjustedCurve(equityCurve);
  const finalValue = adjustedCurve.at(-1).portfolioValue;
  cashflows.push({ date: adjustedCurve.at(-1).date, amount: finalValue });
  const timeWeightedReturn = adjustedCurve.at(-1).twrIndex - 1;
  const years = yearsBetween(adjustedCurve[0].date, adjustedCurve.at(-1).date);
  const dailyReturns = adjustedCurve.slice(1).map((item, index) => item.twrIndex / adjustedCurve[index].twrIndex - 1);
  const volatility = (standardDeviation(dailyReturns) || 0) * Math.sqrt(252);
  const averageDaily = mean(dailyReturns) || 0;
  const drawdown = maximumDrawdown(adjustedCurve.map((item) => ({ date: item.date, nav: item.twrIndex })));
  const benchmarkReturn = history[endIndex].nav / history[startIndex].nav - 1;

  return {
    strategy: 'dca',
    strategyLabel: '定期投入',
    period: {
      requestedStart: input.startDate,
      requestedEnd: input.endDate,
      actualStart: history[startIndex].date,
      actualEnd: history[endIndex].date,
      tradingDays: adjustedCurve.length,
    },
    assumptions: {
      signalTiming: '按月度规则生成指令，下一交易日净值成交',
      navTreatment: '使用累计净值作为含分红再投资的总回报代理',
      feeRate: input.feeRate,
      slippage: input.slippageRate || 0,
      taxes: input.taxRate || 0,
    },
    performance: {
      initialCash: input.initialCash,
      totalContributed,
      finalValue,
      netProfit: finalValue - totalContributed,
      simpleReturnOnContributions: finalValue / totalContributed - 1,
      moneyWeightedReturn: xirr(cashflows),
      timeWeightedReturn,
      annualizedTimeWeightedReturn: years > 0 ? (1 + timeWeightedReturn) ** (1 / years) - 1 : null,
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
    equityCurve: adjustedCurve,
    cashflows,
    disclaimer: '历史回测不代表未来表现；结果未包含申购确认延迟、限购、赎回到账时间和真实费率差异。',
  };
}

export function runBacktest(history, input) {
  input = { slippageRate: 0, taxRate: 0, ...input };
  return input.strategy === 'dca'
    ? monthlyBacktest(history, input)
    : correctDrawdown(runStrategyBacktest(history, input));
}

export { xirr };



