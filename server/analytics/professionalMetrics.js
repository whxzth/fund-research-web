const DEFAULT_PERIODS_PER_YEAR = 252;
const EPSILON = 1e-12;

function isFiniteNumber(value) {
  return Number.isFinite(Number(value));
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function round(value, digits = 8) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function unique(items) {
  return [...new Set(items.filter(Boolean))];
}

function asDateKey(value) {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

function readValue(item) {
  if (isFiniteNumber(item)) return Number(item);
  if (!item || typeof item !== 'object') return null;
  for (const key of ['nav', 'unitNav', 'value', 'price', 'close', 'netValue']) {
    if (isFiniteNumber(item[key])) return Number(item[key]);
  }
  return null;
}

function readReturn(item) {
  if (!item || typeof item !== 'object') return null;
  for (const key of ['return', 'periodReturn', 'dailyReturn', 'rate']) {
    if (isFiniteNumber(item[key])) return Number(item[key]);
  }
  return null;
}

/**
 * Normalize NAV/value or return observations without consulting any network source.
 * Returns are treated as decimal values (0.01 means 1%).
 */
export function normalizeReturnSeries(input, label = 'series') {
  const warnings = [];
  if (!Array.isArray(input)) {
    return {
      label,
      observations: [],
      returns: [],
      firstValue: null,
      latestValue: null,
      asOf: null,
      warnings: [`${label}-missing`],
    };
  }

  const observations = input.map((item, index) => ({
    index,
    date: asDateKey(item && typeof item === 'object' ? item.date ?? item.timestamp : null),
    value: readValue(item),
    explicitReturn: readReturn(item),
  }));

  const dated = observations.filter((item) => item.date);
  if (dated.length === observations.length && dated.length > 1) {
    observations.sort((a, b) => a.date.localeCompare(b.date) || a.index - b.index);
  }

  const returns = [];
  let previousValue = null;
  let invalidCount = 0;
  for (const observation of observations) {
    let value = observation.explicitReturn;
    if (value === null && observation.value !== null && observation.value > 0 && previousValue !== null) {
      value = observation.value / previousValue - 1;
    }
    if (value !== null && Number.isFinite(value) && value > -1) {
      returns.push({ date: observation.date, index: observation.index, return: value, value: observation.value });
    } else if (observation.explicitReturn !== null || (observation.value !== null && observation.value <= 0)) {
      invalidCount += 1;
    }
    if (observation.value !== null && observation.value > 0) previousValue = observation.value;
  }

  if (invalidCount) warnings.push(`${label}-invalid-observations-dropped:${invalidCount}`);
  if (!returns.length) warnings.push(`${label}-insufficient-returns`);
  if (dated.length !== observations.length && dated.length) warnings.push(`${label}-partial-dates`);

  const valued = observations.filter((item) => item.value !== null && item.value > 0);
  return {
    label,
    observations,
    returns,
    firstValue: valued[0]?.value ?? null,
    latestValue: valued.at(-1)?.value ?? null,
    asOf: observations.at(-1)?.date ?? null,
    warnings,
  };
}

function productReturn(returns) {
  if (!returns.length || returns.some((value) => !Number.isFinite(value) || value <= -1)) return null;
  return returns.reduce((product, value) => product * (1 + value), 1) - 1;
}

function annualizeTotal(total, observations, periodsPerYear) {
  if (!Number.isFinite(total) || total <= -1 || !Number.isFinite(observations) || observations <= 0) return null;
  return (1 + total) ** (periodsPerYear / observations) - 1;
}

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function sampleStandardDeviation(values) {
  if (values.length < 2) return null;
  const average = mean(values);
  return Math.sqrt(values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1));
}

function covariance(left, right) {
  if (left.length < 2 || left.length !== right.length) return null;
  const leftMean = mean(left);
  const rightMean = mean(right);
  return left.reduce((sum, value, index) => sum + (value - leftMean) * (right[index] - rightMean), 0) / (left.length - 1);
}

function correlation(left, right) {
  if (left.length < 2 || left.length !== right.length) return null;
  const leftDeviation = sampleStandardDeviation(left);
  const rightDeviation = sampleStandardDeviation(right);
  const pairedCovariance = covariance(left, right);
  if (leftDeviation === null || rightDeviation === null || pairedCovariance === null || leftDeviation <= EPSILON || rightDeviation <= EPSILON) return null;
  return pairedCovariance / (leftDeviation * rightDeviation);
}

function metric(value, sampleSize, method, status = 'ready', reason = null, approximate = false) {
  return {
    value: Number.isFinite(value) ? round(value) : null,
    sampleSize,
    status,
    method,
    approximate,
    reason,
  };
}

function unavailable(sampleSize, method, reason) {
  return metric(null, sampleSize, method, 'unavailable', reason, false);
}

function alignSeries(left, right) {
  const hasDates = left.returns.some((item) => item.date) && right.returns.some((item) => item.date);
  if (hasDates) {
    const rightByDate = new Map(right.returns.filter((item) => item.date).map((item) => [item.date, item.return]));
    const paired = left.returns
      .filter((item) => item.date && rightByDate.has(item.date))
      .map((item) => ({ date: item.date, left: item.return, right: rightByDate.get(item.date) }));
    return { paired, method: 'date-intersection' };
  }
  const size = Math.min(left.returns.length, right.returns.length);
  return {
    paired: Array.from({ length: size }, (_, index) => ({
      date: left.returns[index]?.date ?? right.returns[index]?.date ?? null,
      left: left.returns[index].return,
      right: right.returns[index].return,
    })),
    method: 'observation-index-alignment',
  };
}

function resolveRiskFree({ riskFreeRate, riskFreeHistory }, dates, periodsPerYear, warnings, limitations) {
  if (Array.isArray(riskFreeHistory)) {
    const normalized = normalizeReturnSeries(riskFreeHistory, 'risk-free');
    warnings.push(...normalized.warnings);
    if (normalized.returns.length) {
      const byDate = new Map(normalized.returns.filter((item) => item.date).map((item) => [item.date, item.return]));
      const values = dates.map((date, index) => (date && byDate.has(date) ? byDate.get(date) : normalized.returns[index]?.return ?? null));
      if (values.every((value) => Number.isFinite(value))) return { values, source: 'history' };
      limitations.push('risk-free-history-does-not-cover-all-aligned-observations');
    }
  }
  if (isFiniteNumber(riskFreeRate) && Number(riskFreeRate) > -1) {
    const annualRate = Number(riskFreeRate);
    const perPeriod = (1 + annualRate) ** (1 / periodsPerYear) - 1;
    return { values: dates.map(() => perPeriod), source: 'configured-annual-rate', annualRate };
  }
  limitations.push('risk-free-rate-not-supplied; zero-rate approximation used');
  return { values: dates.map(() => 0), source: 'zero-rate-approximation', annualRate: 0 };
}

function drawdownFromValues(series) {
  const values = series.filter((value) => Number.isFinite(value) && value > 0);
  if (values.length < 2) return { maximum: null, current: null };
  let peak = values[0];
  let maximum = 0;
  for (const value of values) {
    peak = Math.max(peak, value);
    maximum = Math.min(maximum, value / peak - 1);
  }
  const observedPeak = values.reduce((high, value) => Math.max(high, value), values[0]);
  const current = values.at(-1) / observedPeak - 1;
  return { maximum, current };
}

/**
 * Calculate fixed-observation rolling cumulative and annualized returns.
 * Each window is independent and never uses observations after its end date.
 */
export function calculateRollingReturns(input, windows = [20, 60, 120, 252], options = {}) {
  const normalized = input?.returns ? input : normalizeReturnInput(input, options.label || 'series');
  const periodsPerYear = Number(options.periodsPerYear) > 0 ? Number(options.periodsPerYear) : DEFAULT_PERIODS_PER_YEAR;
  const output = {};
  for (const rawWindow of windows) {
    const window = Math.max(1, Math.trunc(Number(rawWindow)));
    const observations = normalized.returns;
    if (observations.length < window) {
      output[window] = {
        window,
        status: 'unavailable',
        sampleSize: observations.length,
        latest: null,
        latestAsOf: normalized.asOf,
        series: [],
        reason: `requires-${window}-returns`,
      };
      continue;
    }
    const series = [];
    for (let index = window - 1; index < observations.length; index += 1) {
      const values = observations.slice(index - window + 1, index + 1).map((item) => item.return);
      const total = productReturn(values);
      series.push({
        asOf: observations[index].date ?? null,
        window,
        sampleSize: window,
        total: round(total),
        annualized: round(annualizeTotal(total, window, periodsPerYear)),
      });
    }
    const latest = series.at(-1);
    output[window] = {
      window,
      status: 'ready',
      sampleSize: observations.length,
      latest: latest?.total ?? null,
      latestAnnualized: latest?.annualized ?? null,
      latestAsOf: latest?.asOf ?? normalized.asOf,
      series,
      method: 'rolling-compounded-return-by-observation-window',
    };
  }
  return output;
}

function calculateAlphaBeta(portfolioReturns, benchmarkReturns, riskFreeValues, periodsPerYear) {
  const portfolioExcess = portfolioReturns.map((value, index) => value - riskFreeValues[index]);
  const benchmarkExcess = benchmarkReturns.map((value, index) => value - riskFreeValues[index]);
  const betaDenominator = covariance(benchmarkExcess, benchmarkExcess);
  const beta = betaDenominator !== null && betaDenominator > EPSILON
    ? covariance(portfolioExcess, benchmarkExcess) / betaDenominator
    : null;
  const alphaPeriodic = beta === null ? null : mean(portfolioExcess) - beta * mean(benchmarkExcess);
  return {
    alpha: alphaPeriodic === null ? null : alphaPeriodic * periodsPerYear,
    alphaPeriodic,
    beta,
    portfolioExcess,
    benchmarkExcess,
  };
}

function captureRatio(portfolioReturns, benchmarkReturns, positive, periodsPerYear) {
  const paired = portfolioReturns
    .map((value, index) => ({ portfolio: value, benchmark: benchmarkReturns[index] }))
    .filter((item) => positive ? item.benchmark > 0 : item.benchmark < 0);
  if (!paired.length) return { value: null, sampleSize: 0 };
  const portfolioTotal = productReturn(paired.map((item) => item.portfolio));
  const benchmarkTotal = productReturn(paired.map((item) => item.benchmark));
  const denominator = annualizeTotal(benchmarkTotal, paired.length, periodsPerYear);
  const numerator = annualizeTotal(portfolioTotal, paired.length, periodsPerYear);
  if (!Number.isFinite(denominator) || Math.abs(denominator) <= EPSILON || !Number.isFinite(numerator)) return { value: null, sampleSize: paired.length };
  return { value: numerator / denominator, sampleSize: paired.length };
}

function buildBenchmarkMetrics(portfolio, benchmark, riskFree, periodsPerYear, warnings, limitations) {
  const aligned = alignSeries(portfolio, benchmark);
  const sampleSize = aligned.paired.length;
  if (sampleSize < 2) {
    const reason = 'benchmark-overlap-insufficient';
    return {
      status: 'unavailable',
      alignment: aligned.method,
      sampleSize,
      alpha: unavailable(sampleSize, 'CAPM-periodic-alpha-annualized-linearly', reason),
      beta: unavailable(sampleSize, 'excess-return-covariance-over-benchmark-variance', reason),
      correlation: unavailable(sampleSize, 'Pearson-correlation-of-period-returns', reason),
      informationRatio: unavailable(sampleSize, 'mean-active-return-over-active-volatility-annualized', reason),
      trackingError: unavailable(sampleSize, 'active-return-sample-standard-deviation-annualized', reason),
      upsideCapture: unavailable(sampleSize, 'conditional-geometric-capture-on-positive-benchmark-periods', reason),
      downsideCapture: unavailable(sampleSize, 'conditional-geometric-capture-on-negative-benchmark-periods', reason),
      excessWinRate: unavailable(sampleSize, 'positive-active-return-rate', reason),
    };
  }
  const dates = aligned.paired.map((item) => item.date);
  const resolvedRiskFree = resolveRiskFree({ riskFreeRate: riskFree.rate, riskFreeHistory: riskFree.history }, dates, periodsPerYear, warnings, limitations);
  const riskFreeValues = resolvedRiskFree.values;
  const portfolioReturns = aligned.paired.map((item) => item.left);
  const benchmarkReturns = aligned.paired.map((item) => item.right);
  const alphaBeta = calculateAlphaBeta(portfolioReturns, benchmarkReturns, riskFreeValues, periodsPerYear);
  const active = portfolioReturns.map((value, index) => value - benchmarkReturns[index]);
  const activeDeviation = sampleStandardDeviation(active);
  const pairedCorrelation = correlation(portfolioReturns, benchmarkReturns);
  const relativeStatus = alphaBeta.beta === null ? 'unavailable' : 'ready';
  const up = captureRatio(portfolioReturns, benchmarkReturns, true, periodsPerYear);
  const down = captureRatio(portfolioReturns, benchmarkReturns, false, periodsPerYear);
  const winCount = active.filter((value) => value > EPSILON).length;
  return {
    status: 'ready',
    alignment: aligned.method,
    sampleSize,
    alpha: metric(alphaBeta.alpha, sampleSize, 'CAPM-periodic-alpha-annualized-linearly', relativeStatus, relativeStatus === 'ready' ? null : 'zero-benchmark-variance', true),
    beta: metric(alphaBeta.beta, sampleSize, 'excess-return-covariance-over-benchmark-variance', relativeStatus, relativeStatus === 'ready' ? null : 'zero-benchmark-variance'),
    correlation: metric(pairedCorrelation, sampleSize, 'Pearson-correlation-of-period-returns', pairedCorrelation === null ? 'unavailable' : 'ready', pairedCorrelation === null ? 'zero-variance-series' : null),
    informationRatio: metric(activeDeviation && activeDeviation > EPSILON ? mean(active) / activeDeviation * Math.sqrt(periodsPerYear) : null, sampleSize, 'mean-active-return-over-active-volatility-annualized', activeDeviation && activeDeviation > EPSILON ? 'ready' : 'unavailable', activeDeviation && activeDeviation > EPSILON ? null : 'zero-active-volatility', true),
    trackingError: metric(activeDeviation === null ? null : activeDeviation * Math.sqrt(periodsPerYear), sampleSize, 'active-return-sample-standard-deviation-annualized'),
    upsideCapture: metric(up.value, up.sampleSize, 'conditional-geometric-capture-on-positive-benchmark-periods', up.value === null ? 'unavailable' : 'ready', up.value === null ? 'positive-benchmark-return-denominator-zero-or-insufficient' : null, true),
    downsideCapture: metric(down.value, down.sampleSize, 'conditional-geometric-capture-on-negative-benchmark-periods', down.value === null ? 'unavailable' : 'ready', down.value === null ? 'negative-benchmark-return-denominator-zero-or-insufficient' : null, true),
    excessWinRate: metric(winCount / sampleSize, sampleSize, 'positive-active-return-rate'),
    activeReturn: metric(mean(active) * periodsPerYear, sampleSize, 'arithmetic-active-return-annualized', 'ready', null, true),
    riskFreeSource: resolvedRiskFree.source,
  };
}

function holdingAttribution(holdings, periodsPerYear, portfolioAnnualized, warnings, limitations) {
  if (!Array.isArray(holdings) || !holdings.length) return null;
  const components = [];
  let sum = 0;
  for (const holding of holdings) {
    const name = String(holding.name ?? holding.code ?? 'unknown');
    let contribution = numberOrNull(holding.annualizedContribution);
    if (contribution === null && Array.isArray(holding.returns)) {
      const values = holding.returns.map(Number).filter((value) => Number.isFinite(value) && value > -1);
      contribution = values.length ? mean(values) * periodsPerYear : null;
    }
    if (contribution === null && isFiniteNumber(holding.weight) && isFiniteNumber(holding.annualizedReturn)) {
      contribution = Number(holding.weight) * Number(holding.annualizedReturn);
    }
    if (contribution === null) {
      limitations.push(`holding-attribution-missing:${name}`);
      continue;
    }
    const item = { name, annualizedContribution: round(contribution), method: 'linearized-weighted-contribution', approximate: true };
    components.push(item);
    sum += contribution;
  }
  if (!components.length) return null;
  warnings.push('holding-attribution-is-linearized-and-not-a-Brinson-decomposition');
  return {
    status: 'approximate',
    method: 'weighted-holding-return-contribution',
    sampleSize: components.length,
    totalAnnualizedReturn: round(portfolioAnnualized),
    components,
    residual: round(Number.isFinite(portfolioAnnualized) ? portfolioAnnualized - sum : null),
  };
}

/**
 * Return attribution uses a single benchmark regression when available, or
 * explicit holding contributions as a linearized approximation. It never
 * invents a benchmark when one is absent.
 */
export function calculateReturnAttribution({ portfolioHistory, benchmarkHistory, holdings = [], riskFreeRate, riskFreeHistory, periodsPerYear = DEFAULT_PERIODS_PER_YEAR } = {}) {
  const portfolio = normalizeReturnSeries(portfolioHistory, 'portfolio');
  const benchmark = normalizeReturnSeries(benchmarkHistory, 'benchmark');
  const warnings = [...portfolio.warnings, ...benchmark.warnings];
  const limitations = [];
  const portfolioAnnualized = annualizeTotal(productReturn(portfolio.returns.map((item) => item.return)), portfolio.returns.length, periodsPerYear);
  if (benchmark.returns.length >= 2 && portfolio.returns.length >= 2) {
    const aligned = alignSeries(portfolio, benchmark);
    if (aligned.paired.length >= 2) {
      const riskFree = resolveRiskFree({ riskFreeRate, riskFreeHistory }, aligned.paired.map((item) => item.date), periodsPerYear, warnings, limitations);
      const alphaBeta = calculateAlphaBeta(aligned.paired.map((item) => item.left), aligned.paired.map((item) => item.right), riskFree.values, periodsPerYear);
      const benchmarkAnnualized = annualizeTotal(productReturn(aligned.paired.map((item) => item.right)), aligned.paired.length, periodsPerYear);
      const benchmarkContribution = Number.isFinite(alphaBeta.beta) && Number.isFinite(benchmarkAnnualized) ? alphaBeta.beta * benchmarkAnnualized : null;
      const residual = Number.isFinite(portfolioAnnualized) && Number.isFinite(benchmarkContribution) && Number.isFinite(alphaBeta.alpha)
        ? portfolioAnnualized - benchmarkContribution - alphaBeta.alpha
        : null;
      warnings.push('single-benchmark-attribution-is-a-regression-approximation');
      return {
        status: 'approximate',
        method: 'single-benchmark-beta-alpha-residual',
        sampleSize: aligned.paired.length,
        asOf: portfolio.asOf,
        totalAnnualizedReturn: round(portfolioAnnualized),
        components: {
          benchmark: round(benchmarkContribution),
          alpha: round(alphaBeta.alpha),
          residual: round(residual),
        },
        beta: round(alphaBeta.beta),
        warnings: unique(warnings),
        limitations: unique(limitations),
      };
    }
  }
  const holding = holdingAttribution(holdings, periodsPerYear, portfolioAnnualized, warnings, limitations);
  if (holding) {
    return { ...holding, asOf: portfolio.asOf, warnings: unique(warnings), limitations: unique(limitations) };
  }
  warnings.push('benchmark-missing-attribution-not-computed');
  limitations.push('return-attribution-requires-overlapping-benchmark-or-explicit-holding-contributions');
  return {
    status: 'unavailable',
    method: 'no-benchmark-or-holding-contributions',
    sampleSize: portfolio.returns.length,
    asOf: portfolio.asOf,
    totalAnnualizedReturn: round(portfolioAnnualized),
    components: { benchmark: null, alpha: null, residual: null },
    warnings: unique(warnings),
    limitations: unique(limitations),
  };
}

/**
 * Main professional metrics entry point. Inputs are local arrays of NAV/value
 * observations or decimal return observations. Benchmark-dependent metrics are
 * explicitly unavailable if no overlapping benchmark is supplied.
 */
export function calculateProfessionalMetrics({
  portfolioHistory,
  history,
  fundHistory,
  benchmarkHistory,
  benchmark,
  riskFreeRate,
  riskFreeHistory,
  periodsPerYear = DEFAULT_PERIODS_PER_YEAR,
  rollingWindows = [20, 60, 120, 252],
  holdings = [],
  asOf,
} = {}) {
  const portfolioInput = portfolioHistory ?? history ?? fundHistory;
  const portfolio = normalizeReturnSeries(portfolioInput, 'portfolio');
  const benchmarkSeries = benchmarkHistory ?? benchmark;
  const benchmarkNormalized = Array.isArray(benchmarkSeries) ? normalizeReturnSeries(benchmarkSeries, 'benchmark') : null;
  const warnings = [...portfolio.warnings, ...(benchmarkNormalized?.warnings ?? [])];
  const limitations = [];
  const periods = Number(periodsPerYear) > 0 ? Number(periodsPerYear) : DEFAULT_PERIODS_PER_YEAR;
  const returns = portfolio.returns.map((item) => item.return);
  const sampleSize = returns.length;
  const total = productReturn(returns);
  const annualized = annualizeTotal(total, sampleSize, periods);
  const riskFree = resolveRiskFree({ riskFreeRate, riskFreeHistory }, portfolio.returns.map((item) => item.date), periods, warnings, limitations);
  const excess = returns.map((value, index) => value - riskFree.values[index]);
  const volatility = sampleStandardDeviation(returns);
  const annualizedVolatility = volatility === null ? null : volatility * Math.sqrt(periods);
  const downside = sampleSize ? Math.sqrt(mean(excess.map((value) => Math.min(0, value) ** 2)) || 0) * Math.sqrt(periods) : null;
  const drawdown = drawdownFromValues(portfolio.observations.map((item) => item.value));
  const sharpe = volatility && volatility > EPSILON ? mean(excess) * periods / (volatility * Math.sqrt(periods)) : null;
  const sortino = downside > EPSILON ? mean(excess) * periods / downside : null;
  const calmar = drawdown.maximum !== null && drawdown.maximum < -EPSILON && annualized !== null ? annualized / Math.abs(drawdown.maximum) : null;
  if (sampleSize < 2) limitations.push('at-least-two-valid-returns-required-for-risk-statistics');
  if (drawdown.maximum === null) limitations.push('valid-positive-value-history-required-for-drawdown-and-calmar');

  const benchmarkMetrics = benchmarkNormalized
    ? buildBenchmarkMetrics(portfolio, benchmarkNormalized, { rate: riskFreeRate, history: riskFreeHistory }, periods, warnings, limitations)
    : {
        status: 'unavailable',
        alignment: null,
        sampleSize: 0,
        alpha: unavailable(0, 'CAPM-periodic-alpha-annualized-linearly', 'benchmark-missing'),
        beta: unavailable(0, 'excess-return-covariance-over-benchmark-variance', 'benchmark-missing'),
        correlation: unavailable(0, 'Pearson-correlation-of-period-returns', 'benchmark-missing'),
        informationRatio: unavailable(0, 'mean-active-return-over-active-volatility-annualized', 'benchmark-missing'),
        trackingError: unavailable(0, 'active-return-sample-standard-deviation-annualized', 'benchmark-missing'),
        upsideCapture: unavailable(0, 'conditional-geometric-capture-on-positive-benchmark-periods', 'benchmark-missing'),
        downsideCapture: unavailable(0, 'conditional-geometric-capture-on-negative-benchmark-periods', 'benchmark-missing'),
        excessWinRate: unavailable(0, 'positive-active-return-rate', 'benchmark-missing'),
      };
  if (!benchmarkNormalized) {
    warnings.push('benchmark-missing-benchmark-dependent-metrics-unavailable');
    limitations.push('benchmark-dependent-metrics-require-explicit-overlapping-benchmark-history');
  }

  const attribution = calculateReturnAttribution({
    portfolioHistory: portfolioInput,
    benchmarkHistory: benchmarkSeries,
    holdings,
    riskFreeRate,
    riskFreeHistory,
    periodsPerYear: periods,
  });
  warnings.push(...(attribution.warnings ?? []));
  limitations.push(...(attribution.limitations ?? []));

  const riskAdjusted = {
    sharpe: metric(sharpe, sampleSize, 'mean-excess-return-over-sample-volatility-annualized', sharpe === null ? 'unavailable' : 'ready', sharpe === null ? 'volatility-zero-or-insufficient' : null, true),
    sortino: metric(sortino, sampleSize, 'mean-excess-return-over-downside-deviation-annualized', sortino === null ? 'unavailable' : 'ready', sortino === null ? 'downside-deviation-zero-or-insufficient' : null, true),
    calmar: metric(calmar, sampleSize, 'annualized-return-over-absolute-maximum-drawdown', calmar === null ? 'unavailable' : 'ready', calmar === null ? 'drawdown-zero-or-insufficient' : null, true),
  };
  const status = sampleSize >= 2 ? (benchmarkNormalized && benchmarkMetrics.status === 'ready' ? 'ready' : 'partial') : 'unavailable';
  return {
    status,
    asOf: asOf ?? portfolio.asOf ?? benchmarkNormalized?.asOf ?? null,
    observationCount: portfolio.observations.length,
    sampleSize: {
      portfolioReturns: sampleSize,
      benchmarkReturns: benchmarkNormalized?.returns.length ?? 0,
      benchmarkOverlap: benchmarkMetrics.sampleSize,
    },
    periodsPerYear: periods,
    methodology: {
      returnUnit: 'decimal',
      annualization: 'compound-by-observation-count',
      riskFreeRate: {
        source: riskFree.source,
        annualRate: riskFree.annualRate ?? null,
      },
      alignment: benchmarkMetrics.alignment,
      strictMissingData: true,
    },
    totalReturn: metric(total, sampleSize, 'compounded-period-return', total === null ? 'unavailable' : 'ready', total === null ? 'insufficient-or-invalid-return-sample' : null),
    annualizedReturn: metric(annualized, sampleSize, 'compound-return-annualized-by-observation-count', annualized === null ? 'unavailable' : 'ready', annualized === null ? 'insufficient-or-invalid-return-sample' : null, true),
    rollingReturns: calculateRollingReturns(portfolio, rollingWindows, { periodsPerYear: periods }),
    risk: {
      volatility: metric(annualizedVolatility, sampleSize, 'sample-standard-deviation-annualized', annualizedVolatility === null ? 'unavailable' : 'ready', annualizedVolatility === null ? 'insufficient-return-sample' : null, true),
      downsideDeviation: metric(downside, sampleSize, 'square-root-mean-squared-negative-excess-return-annualized', downside === null ? 'unavailable' : 'ready', downside === null ? 'insufficient-return-sample' : null, true),
      maximumDrawdown: metric(drawdown.maximum, sampleSize, 'peak-to-trough-drawdown-on-positive-value-history', drawdown.maximum === null ? 'unavailable' : 'ready'),
      currentDrawdown: metric(drawdown.current, sampleSize, 'latest-value-over-observed-peak-minus-one', drawdown.current === null ? 'unavailable' : 'ready'),
    },
    riskAdjusted,
    benchmarkRelative: benchmarkMetrics,
    attribution,
    warnings: unique(warnings),
    limitations: unique(limitations),
  };
}

export const buildProfessionalMetrics = calculateProfessionalMetrics;
export const professionalMetrics = calculateProfessionalMetrics;

function normalizeReturnInput(input, label) {
  if (Array.isArray(input) && input.every((item) => isFiniteNumber(item))) {
    return {
      label,
      observations: input.map((item, index) => ({ index, date: null, value: null, explicitReturn: Number(item) })),
      returns: input.map((item, index) => ({ index, date: null, return: Number(item), value: null })),
      firstValue: null,
      latestValue: null,
      asOf: null,
      warnings: [],
    };
  }
  return normalizeReturnSeries(input, label);
}

export const calculateCorrelation = (left, right) => {
  const leftSeries = normalizeReturnInput(left, 'left');
  const rightSeries = normalizeReturnInput(right, 'right');
  const aligned = alignSeries(leftSeries, rightSeries);
  const value = correlation(aligned.paired.map((item) => item.left), aligned.paired.map((item) => item.right));
  const reason = aligned.paired.length < 2 ? 'insufficient-overlap' : value === null ? 'zero-variance-series' : null;
  return metric(value, aligned.paired.length, 'Pearson-correlation-of-period-returns', value === null ? 'unavailable' : 'ready', reason);
};

export const calculateAnnualizedReturn = (returns, periodsPerYear = DEFAULT_PERIODS_PER_YEAR) => {
  const values = (returns ?? []).map(Number).filter((value) => Number.isFinite(value) && value > -1);
  const total = productReturn(values);
  return metric(annualizeTotal(total, values.length, periodsPerYear), values.length, 'compound-return-annualized-by-observation-count', values.length ? 'ready' : 'unavailable', values.length ? null : 'insufficient-return-sample', true);
};
