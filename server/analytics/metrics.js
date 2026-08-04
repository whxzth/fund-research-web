import { mean, quantile, round, simpleReturn, standardDeviation, TRADING_DAYS, yearsBetween } from './math.js';
import { getRiskProfile } from './risk.js';

function periodReturn(values, days) {
  if (values.length <= days) return null;
  return simpleReturn(values.at(-(days + 1)), values.at(-1));
}

function annualizePeriodReturn(value, observations) {
  if (!Number.isFinite(value) || value <= -1 || !Number.isFinite(observations) || observations <= 0) return null;
  return (1 + value) ** (TRADING_DAYS / observations) - 1;
}

function calendarDays(start, end) {
  const startTime = new Date(`${start}T00:00:00Z`).getTime();
  const endTime = new Date(`${end}T00:00:00Z`).getTime();
  return Number.isFinite(startTime) && Number.isFinite(endTime) ? Math.max(0, Math.round((endTime - startTime) / 86_400_000)) : null;
}

export function maximumDrawdown(history) {
  if (!Array.isArray(history) || !history.length) return { value: null, peakDate: null, troughDate: null, recoveryDate: null, recoveryDays: null, currentDrawdown: null, currentUnderwaterDays: null };
  let peak = history[0];
  let trough = history[0];
  let worst = 0;
  let worstPeak = history[0];
  let worstTrough = history[0];
  let latestPeak = history[0];
  let latestPeakIndex = 0;
  let worstTroughIndex = 0;
  for (let index = 0; index < history.length; index += 1) {
    const item = history[index];
    if (item.nav > peak.nav) {
      peak = item;
      trough = item;
    }
    if (item.nav > latestPeak.nav) {
      latestPeak = item;
      latestPeakIndex = index;
    }
    if (item.nav < trough.nav) trough = item;
    const drawdown = item.nav / peak.nav - 1;
    if (drawdown < worst) {
      worst = drawdown;
      worstPeak = peak;
      worstTrough = item;
      worstTroughIndex = index;
    }
  }
  const recovered = history.slice(worstTroughIndex + 1).find((item) => item.nav >= worstPeak.nav);
  const current = history.at(-1);
  return {
    value: worst,
    peakDate: worstPeak.date,
    troughDate: worstTrough.date,
    recoveryDate: recovered?.date || null,
    recoveryDays: recovered ? calendarDays(worstTrough.date, recovered.date) : null,
    currentDrawdown: current.nav / latestPeak.nav - 1,
    currentUnderwaterDays: calendarDays(latestPeak.date, current.date),
    currentPeakDate: latestPeak.date,
  };
}

function resolveRiskFreeRate(value) {
  const configured = Number(value ?? process.env.RISK_FREE_RATE);
  return Number.isFinite(configured) && configured >= 0 && configured <= 0.2 ? configured : 0.015;
}

export function calculateMetrics(history, { riskFreeRate } = {}) {
  if (!Array.isArray(history) || history.length < 2) throw new RangeError('At least two history observations are required');
  const values = history.map((item) => Number(item.nav));
  if (values.some((value) => !Number.isFinite(value) || value <= 0)) throw new RangeError('History contains invalid analysis values');
  const dailyReturns = values.slice(1).map((value, index) => value / values[index] - 1);
  const configuredRiskFreeRate = resolveRiskFreeRate(riskFreeRate);
  const dailyRiskFreeRate = (1 + configuredRiskFreeRate) ** (1 / TRADING_DAYS) - 1;
  const excessReturns = dailyReturns.map((value) => value - dailyRiskFreeRate);
  const averageExcessDaily = mean(excessReturns) || 0;
  const dailyVolatility = standardDeviation(dailyReturns) || 0;
  const annualizedVolatility = dailyVolatility * Math.sqrt(TRADING_DAYS);
  const downsideExcess = excessReturns.map((value) => Math.min(0, value));
  const downsideDeviation = Math.sqrt(mean(downsideExcess.map((value) => value ** 2)) || 0) * Math.sqrt(TRADING_DAYS);
  const years = yearsBetween(history[0].date, history.at(-1).date);
  const totalReturn = simpleReturn(values[0], values.at(-1));
  const annualizedReturn = years > 0 && totalReturn > -1 ? (1 + totalReturn) ** (1 / years) - 1 : null;
  const drawdown = maximumDrawdown(history);
  const positiveDays = dailyReturns.filter((value) => value > 0).length;
  const valueAtRisk95 = quantile(dailyReturns, 0.05);
  const tailReturns = dailyReturns.filter((value) => value <= valueAtRisk95);
  const conditionalValueAtRisk95 = mean(tailReturns);
  const recent3YearReturn = periodReturn(values, 756);

  return {
    asOf: history.at(-1).date,
    observationCount: history.length,
    inceptionDate: history[0].date,
    latestNav: values.at(-1),
    riskFreeRate: configuredRiskFreeRate,
    returns: {
      days1: dailyReturns.at(-1),
      days5: periodReturn(values, 5),
      days20: periodReturn(values, 20),
      days60: periodReturn(values, 60),
      days120: periodReturn(values, 120),
      days252: periodReturn(values, 252),
      days756: recent3YearReturn,
      recent3YearAnnualized: annualizePeriodReturn(recent3YearReturn, 756),
      total: totalReturn,
      annualized: annualizedReturn,
    },
    risk: {
      annualizedVolatility,
      maximumDrawdown: drawdown.value,
      maximumDrawdownPeakDate: drawdown.peakDate,
      maximumDrawdownTroughDate: drawdown.troughDate,
      maximumDrawdownRecoveryDate: drawdown.recoveryDate,
      maximumDrawdownRecoveryDays: drawdown.recoveryDays,
      currentDrawdown: drawdown.currentDrawdown,
      currentPeakDate: drawdown.currentPeakDate,
      currentUnderwaterDays: drawdown.currentUnderwaterDays,
      downsideDeviation,
      valueAtRisk95,
      conditionalValueAtRisk95,
      worstDailyReturn: Math.min(...dailyReturns),
    },
    ratios: {
      sharpe: annualizedVolatility > 0 ? averageExcessDaily * TRADING_DAYS / annualizedVolatility : null,
      sortino: downsideDeviation > 0 ? averageExcessDaily * TRADING_DAYS / downsideDeviation : null,
      positiveDayRate: dailyReturns.length ? positiveDays / dailyReturns.length : null,
    },
  };
}

export function scoreFund(metrics, forecast, riskProfile = 'balanced') {
  const profile = getRiskProfile(riskProfile);
  const comparableAnnualizedReturn = metrics.returns.recent3YearAnnualized
    ?? metrics.returns.annualized
    ?? metrics.returns.days252
    ?? 0;
  const sharpe = metrics.ratios.sharpe || 0;
  const probability = forecast?.directionProbability ?? 0.5;
  const confidence = forecast?.confidence ?? 0;
  const returnScore = Math.max(0, Math.min(30, (comparableAnnualizedReturn + 0.05) * 100));
  const qualityScore = Math.max(0, Math.min(25, (sharpe + 0.5) * 12.5));
  const forecastScore = Math.max(0, Math.min(25, (probability - 0.5) * 50)) * Math.max(0.25, confidence);
  const volatilityPenalty = Math.max(0, metrics.risk.annualizedVolatility - profile.volatilityLimit) * 70;
  const drawdownPenalty = Math.max(0, profile.drawdownLimit - metrics.risk.maximumDrawdown) * 45;
  return round(Math.max(0, Math.min(100, 20 + returnScore + qualityScore + forecastScore - volatilityPenalty - drawdownPenalty)), 2);
}