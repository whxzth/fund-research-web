import { mean, standardDeviation } from './math.js';

export function emaSeries(values, period) {
  if (!values.length) return [];
  const multiplier = 2 / (period + 1);
  const result = [values[0]];
  for (let index = 1; index < values.length; index += 1) {
    result.push(values[index] * multiplier + result[index - 1] * (1 - multiplier));
  }
  return result;
}

export function rsiAt(values, index, period = 14) {
  if (index < period) return null;
  let gains = 0;
  let losses = 0;
  for (let cursor = index - period + 1; cursor <= index; cursor += 1) {
    const change = values[cursor] - values[cursor - 1];
    if (change >= 0) gains += change;
    else losses -= change;
  }
  if (losses === 0) return gains === 0 ? 50 : 100;
  const relativeStrength = gains / losses;
  return 100 - 100 / (1 + relativeStrength);
}

export function rollingMeanAt(values, index, period) {
  if (index + 1 < period) return null;
  return mean(values.slice(index - period + 1, index + 1));
}

export function rollingVolatilityAt(returns, index, period = 20) {
  if (index < period) return null;
  const daily = returns.slice(index - period + 1, index + 1);
  const volatility = standardDeviation(daily);
  return volatility === null ? null : volatility * Math.sqrt(252);
}

export function drawdownAt(values, index, period = 60) {
  if (index < 1) return null;
  const start = Math.max(0, index - period + 1);
  const peak = Math.max(...values.slice(start, index + 1));
  return peak > 0 ? values[index] / peak - 1 : null;
}

export function buildIndicatorSeries(history) {
  const values = history.map((item) => item.nav);
  const returns = values.map((value, index) => (index ? value / values[index - 1] - 1 : 0));
  const ema12 = emaSeries(values, 12);
  const ema26 = emaSeries(values, 26);
  const macd = values.map((_, index) => ema12[index] - ema26[index]);
  const signal = emaSeries(macd, 9);

  return history.map((item, index) => {
    const sma20 = rollingMeanAt(values, index, 20);
    const sma60 = rollingMeanAt(values, index, 60);
    const window20 = index >= 19 ? values.slice(index - 19, index + 1) : [];
    const bandDeviation = window20.length ? standardDeviation(window20) : null;
    return {
      date: item.date,
      nav: item.nav,
      sma20,
      sma60,
      ema12: ema12[index],
      ema26: ema26[index],
      macd: macd[index],
      macdSignal: signal[index],
      macdHistogram: macd[index] - signal[index],
      rsi14: rsiAt(values, index),
      volatility20: rollingVolatilityAt(returns, index),
      drawdown60: drawdownAt(values, index),
      bollingerUpper: sma20 !== null && bandDeviation !== null ? sma20 + 2 * bandDeviation : null,
      bollingerLower: sma20 !== null && bandDeviation !== null ? sma20 - 2 * bandDeviation : null,
    };
  });
}

export function currentIndicators(history) {
  const series = buildIndicatorSeries(history);
  const latest = series.at(-1);
  const previous = series.at(-2);
  return {
    ...latest,
    macdCross: latest.macdHistogram >= 0 && previous?.macdHistogram < 0
      ? 'bullish'
      : latest.macdHistogram < 0 && previous?.macdHistogram >= 0
        ? 'bearish'
        : 'none',
    aboveSma20: latest.sma20 === null ? null : latest.nav > latest.sma20,
    aboveSma60: latest.sma60 === null ? null : latest.nav > latest.sma60,
  };
}

