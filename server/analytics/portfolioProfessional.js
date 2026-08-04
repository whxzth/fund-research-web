import { clamp, round } from './math.js';
import {
  PORTFOLIO_ANALYTICS_VERSION,
  PORTFOLIO_ANALYTICS_METHODOLOGY,
  normalizeExposure as baseNormalizeExposure,
  normalizeHoldingsDisclosure as baseNormalizeHoldingsDisclosure,
  normalizePortfolioHoldings as baseNormalizePortfolioHoldings,
  computePortfolioExposures as baseComputePortfolioExposures,
  computeHoldingsOverlap as baseComputeHoldingsOverlap,
  computeRiskContributions as baseComputeRiskContributions,
  optimizeRebalance as baseOptimizeRebalance,
} from './portfolioOptimization.js';

const CASH_CODE = '__CASH__';
const DIMENSIONS = ['assets', 'industries', 'regions', 'styles'];
const ALIASES = {
  assets: ['assets', 'assetClasses', 'assetClass', 'assetExposure'],
  industries: ['industries', 'industry', 'sectors', 'sectorExposure'],
  regions: ['regions', 'region', 'geographies', 'geographicExposure'],
  styles: ['styles', 'style', 'styleExposure'],
};

function finite(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function parseSignedRate(value) {
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return null;
    if (text.endsWith('%')) {
      const percentage = finite(text.slice(0, -1));
      return percentage !== null && Math.abs(percentage) <= 100 ? percentage / 100 : null;
    }
    value = finite(text);
  }
  const number = finite(value);
  if (number === null || Math.abs(number) > 100) return null;
  return Math.abs(number) <= 1 ? number : number / 100;
}

function parseWeight(value) {
  const rate = parseSignedRate(value);
  return rate !== null && rate >= 0 ? rate : null;
}

function parseDate(value) {
  if (value === null || value === undefined || value === '') return null;
  return Number.isNaN(new Date(value).getTime()) ? null : String(value);
}

function first(...values) {
  return values.find((value) => value !== null && value !== undefined && value !== '') ?? null;
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function exposureSource(record, dimension) {
  for (const key of ALIASES[dimension]) {
    if (record?.[key] !== null && record?.[key] !== undefined) return record[key];
    if (record?.exposures?.[key] !== null && record?.exposures?.[key] !== undefined) return record.exposures[key];
  }
  return null;
}

function disclosureRows(record) {
  return first(record?.holdings, record?.topHoldings, record?.positions, record?.underlyingHoldings);
}

function keepUnknownUnscaled(result, itemKey) {
  if (result.reportedWeight === null || result.reportedWeight === undefined) return result;
  const denominator = result.reportedWeight > 1 ? result.reportedWeight : 1;
  return {
    ...result,
    [itemKey]: result[itemKey].map((item) => ({
      ...item,
      normalizedWeight: round(item.reportedWeight / denominator),
    })),
  };
}

function unwrapRows(source, keys) {
  if (!source || Array.isArray(source) || typeof source !== 'object') return source;
  for (const key of keys) if (Array.isArray(source[key])) return source[key];
  return source;
}

/** Strict exposure normalization: disclosed weights below 100% remain partial. */
export function normalizeExposure(source, options = {}) {
  const rows = unwrapRows(source, ['items', 'rows', 'allocations']);
  const normalized = keepUnknownUnscaled(baseNormalizeExposure(rows, {
    ...options,
    asOf: first(options.asOf, source?.asOf, source?.reportDate),
    status: first(options.status, source?.dataStatus),
  }), 'items');
  const suppliedCoverage = parseWeight(first(source?.coverageRatio, source?.coverage, source?.coveredWeight));
  if (suppliedCoverage === null) return normalized;
  return {
    ...normalized,
    coverageRatio: round(suppliedCoverage),
    uncoveredWeight: round(1 - suppliedCoverage),
    dataStatus: normalized.items.length && suppliedCoverage >= 1 - 1e-6 ? normalized.dataStatus : normalized.items.length ? 'partial' : 'unavailable',
  };
}

/** Strict holdings normalization: undisclosed holdings remain an unknown bucket. */
export function normalizeHoldingsDisclosure(source, options = {}) {
  const rows = unwrapRows(source, ['rows', 'items', 'holdings']);
  const normalized = keepUnknownUnscaled(baseNormalizeHoldingsDisclosure(rows, {
    ...options,
    asOf: first(options.asOf, source?.asOf, source?.reportDate),
  }), 'rows');
  const suppliedCoverage = parseWeight(first(source?.coverageRatio, source?.coverage, source?.coveredWeight));
  if (suppliedCoverage === null) return normalized;
  return {
    ...normalized,
    coverageRatio: round(suppliedCoverage),
    uncoveredWeight: round(1 - suppliedCoverage),
    dataStatus: normalized.rows.length && suppliedCoverage >= 1 - 1e-6 ? normalized.dataStatus : normalized.rows.length ? 'partial' : 'unavailable',
  };
}

/** Normalize current positions and correctly accept signed percentage returns. */
export function normalizePortfolioHoldings(holdings = [], options = {}) {
  const normalized = baseNormalizePortfolioHoldings(holdings, options);
  return {
    ...normalized,
    rows: normalized.rows.map((row) => {
      const metadata = row.metadata || {};
      return {
        ...row,
        expectedReturn: parseSignedRate(first(metadata.expectedReturn, metadata.returnRate, metadata.periodReturn)),
        returnRate: parseSignedRate(first(metadata.returnRate, metadata.periodReturn, metadata.returnPct)),
      };
    }),
  };
}

export function normalizePortfolioDisclosures(disclosures = []) {
  const records = new Map();
  const warnings = [];
  for (const record of Array.isArray(disclosures) ? disclosures : []) {
    const code = String(first(record?.code, record?.fundCode, record?.id) || '').trim();
    if (!code) {
      warnings.push('Disclosure without a fund code was ignored');
      continue;
    }
    const asOf = parseDate(first(record?.asOf, record?.reportDate, record?.announcementDate));
    const exposures = Object.fromEntries(DIMENSIONS.map((dimension) => [
      dimension,
      normalizeExposure(exposureSource(record, dimension), { dimension, asOf, status: record?.dataStatus }),
    ]));
    const underlying = normalizeHoldingsDisclosure(disclosureRows(record), { code, asOf });
    records.set(code, { code, asOf, exposures, underlying, source: record });
  }
  return { records, warnings: unique(warnings) };
}

function latestDate(records, selector) {
  const dates = [...records.values()].map(selector).filter(Boolean).sort();
  return dates.at(-1) || null;
}

export function computePortfolioExposures(positions, disclosuresByCode) {
  const result = baseComputePortfolioExposures(positions, disclosuresByCode);
  for (const dimension of DIMENSIONS) {
    result[dimension].asOf = latestDate(disclosuresByCode, (record) => record.exposures?.[dimension]?.asOf);
  }
  return result;
}

export function computeHoldingsOverlap(positions, disclosuresByCode, options = {}) {
  const result = baseComputeHoldingsOverlap(positions, disclosuresByCode, options);
  result.asOf = latestDate(disclosuresByCode, (record) => record.underlying?.asOf);
  result.reportDates = unique([...disclosuresByCode.values()].map((record) => record.underlying?.asOf));
  if (result.reportDates.length > 1) {
    result.dataStatus = 'partial';
    result.warnings = unique([...result.warnings, 'Underlying disclosures use different report dates']);
    result.limitations = unique([...result.limitations, 'Overlap may be affected by disclosure-date mismatch']);
  }
  return result;
}

export function computeRiskContributions(positions, analyses = []) {
  return baseComputeRiskContributions(positions, analyses);
}

function scenarioDimensionMap(scenario, dimension) {
  if (dimension === 'assets') return first(scenario?.assetShocks, scenario?.assets);
  if (dimension === 'industries') return first(scenario?.industryShocks, scenario?.industries);
  if (dimension === 'regions') return first(scenario?.regionShocks, scenario?.regions);
  return first(scenario?.styleShocks, scenario?.styles);
}

function directShock(scenario, code) {
  return parseSignedRate(first(scenario?.shocksByCode?.[code], scenario?.shocks?.[code]));
}

/**
 * Stress only the disclosed fraction that has a matching shock. Unknown
 * exposure contributes to `unknownWeight`, never to an assumed zero-loss row.
 */
export function computeStressScenarios(positions, disclosuresByCode, scenarios = [], { cash = 0 } = {}) {
  const totalValue = positions.reduce((sum, position) => sum + position.value, 0) + (finite(cash) || 0);
  const output = [];
  const warnings = [];
  const limitations = [];
  for (const scenario of Array.isArray(scenarios) ? scenarios : []) {
    let change = 0;
    let coveredValue = 0;
    const rows = [];
    const missingCodes = [];
    for (const position of positions) {
      const byCode = directShock(scenario, position.code);
      if (byCode !== null) {
        change += position.value * byCode;
        coveredValue += position.value;
        rows.push({ code: position.code, shock: round(byCode), coveredFraction: 1, change: round(position.value * byCode), source: 'code' });
        continue;
      }
      const fallback = parseSignedRate(first(scenario?.defaultShock, scenario?.shock));
      if (fallback !== null) {
        change += position.value * fallback;
        coveredValue += position.value;
        rows.push({ code: position.code, shock: round(fallback), coveredFraction: 1, change: round(position.value * fallback), source: 'default' });
        continue;
      }
      const disclosure = disclosuresByCode.get(position.code);
      let fundChangeRate = 0;
      let coveredFraction = 0;
      const dimensionsUsed = [];
      for (const dimension of DIMENSIONS) {
        const shockMap = scenarioDimensionMap(scenario, dimension);
        if (!shockMap || typeof shockMap !== 'object') continue;
        const exposure = disclosure?.exposures?.[dimension];
        if (!exposure || exposure.dataStatus === 'unavailable') continue;
        let dimensionCovered = 0;
        let dimensionChange = 0;
        for (const item of exposure.items) {
          const shock = parseSignedRate(shockMap[item.label]);
          if (shock === null) continue;
          dimensionCovered += item.normalizedWeight;
          dimensionChange += item.normalizedWeight * shock;
        }
        if (dimensionCovered > 0) {
          coveredFraction = Math.max(coveredFraction, clamp(dimensionCovered, 0, 1));
          fundChangeRate += dimensionChange;
          dimensionsUsed.push(dimension);
          break;
        }
      }
      if (!dimensionsUsed.length) {
        missingCodes.push(position.code);
        rows.push({ code: position.code, shock: null, coveredFraction: 0, change: null, source: 'unavailable' });
        continue;
      }
      const positionChange = position.value * fundChangeRate;
      change += positionChange;
      coveredValue += position.value * coveredFraction;
      rows.push({ code: position.code, shock: round(fundChangeRate), coveredFraction: round(coveredFraction), change: round(positionChange), source: dimensionsUsed[0] });
    }
    const cashShock = parseSignedRate(scenario?.cashShock);
    if (cashShock !== null && cash > 0) {
      change += cash * cashShock;
      coveredValue += cash;
    } else if (cash > 0 && scenario?.cashShock !== undefined) {
      limitations.push(`${scenario?.id || scenario?.label || 'scenario'} has an invalid cash shock`);
    }
    const coverageRatio = totalValue ? clamp(coveredValue / totalValue, 0, 1) : 0;
    const dataStatus = !rows.length ? 'unavailable' : coverageRatio >= 1 - 1e-6 ? 'ready' : coverageRatio > 0 ? 'partial' : 'unavailable';
    if (coverageRatio < 1 - 1e-6) limitations.push(`${scenario?.id || scenario?.label || 'scenario'} covers ${(coverageRatio * 100).toFixed(2)}% of portfolio value`);
    output.push({
      id: first(scenario?.id, scenario?.label, `scenario-${output.length + 1}`),
      label: first(scenario?.label, scenario?.id, 'stress scenario'),
      dataStatus,
      asOf: parseDate(first(scenario?.asOf, scenario?.reportDate)),
      rows,
      coveredWeight: round(coverageRatio),
      unknownWeight: round(Math.max(0, 1 - coverageRatio)),
      change: round(change),
      changeRate: totalValue ? round(change / totalValue) : null,
      endingValue: totalValue ? round(totalValue + change) : null,
      missingCodes: unique(missingCodes),
    });
  }
  if (!output.length) limitations.push('No stress scenario supplied; no result was invented');
  if (output.some((scenario) => scenario.dataStatus === 'partial')) warnings.push('One or more stress scenarios have partial disclosure coverage');
  return {
    dataStatus: !output.length ? 'unavailable' : output.every((scenario) => scenario.dataStatus === 'ready') ? 'ready' : output.some((scenario) => scenario.dataStatus !== 'unavailable') ? 'partial' : 'unavailable',
    scenarios: output,
    warnings: unique(warnings),
    limitations: unique(limitations),
    version: PORTFOLIO_ANALYTICS_VERSION,
  };
}

function projectedExposure(weights, dimension, disclosuresByCode) {
  const items = new Map();
  let coveredWeight = 0;
  for (const [code, rawWeight] of Object.entries(weights || {})) {
    if (code === CASH_CODE) {
      coveredWeight += Math.max(0, finite(rawWeight) || 0);
      continue;
    }
    const portfolioWeight = finite(rawWeight);
    if (portfolioWeight === null || portfolioWeight <= 0) continue;
    const exposure = disclosuresByCode.get(code)?.exposures?.[dimension];
    if (!exposure || exposure.dataStatus === 'unavailable') continue;
    coveredWeight += portfolioWeight * exposure.coverageRatio;
    for (const item of exposure.items) items.set(item.label, (items.get(item.label) || 0) + portfolioWeight * item.normalizedWeight);
  }
  return { items, coveredWeight: clamp(coveredWeight, 0, 1) };
}

function validateExposureConstraints(weights, disclosuresByCode, maximums = {}) {
  const violations = [];
  const limitations = [];
  const checks = [];
  for (const dimension of DIMENSIONS) {
    const bounds = maximums?.[dimension];
    if (!bounds || typeof bounds !== 'object') continue;
    const aggregate = projectedExposure(weights, dimension, disclosuresByCode);
    if (aggregate.coveredWeight < 1 - 1e-6) limitations.push(`${dimension} constraint check has ${(1 - aggregate.coveredWeight) * 100}% unknown exposure`);
    for (const [label, rawMaximum] of Object.entries(bounds)) {
      const maximum = parseWeight(rawMaximum);
      if (maximum === null) {
        violations.push({ dimension, label, type: 'invalid-bound', bound: rawMaximum });
        continue;
      }
      const actual = aggregate.items.get(label) || 0;
      const passed = actual <= maximum + 1e-8;
      checks.push({ dimension, label, actual: round(actual), maximum: round(maximum), passed, coverageRatio: round(aggregate.coveredWeight) });
      if (!passed) violations.push({ dimension, label, type: 'maximum-exposure', actual: round(actual), bound: round(maximum) });
    }
  }
  return { checks, violations, limitations: unique(limitations) };
}

export function optimizeRebalance(input = {}) {
  const result = baseOptimizeRebalance(input);
  const disclosureMap = input.disclosuresByCode instanceof Map ? input.disclosuresByCode : new Map();
  const exposureCheck = validateExposureConstraints(result.projectedWeights, disclosureMap, input.constraints?.maxExposure);
  if (!exposureCheck.violations.length) {
    const incompleteConstraintData = exposureCheck.limitations.length > 0;
    return {
      ...result,
      dataStatus: incompleteConstraintData && result.dataStatus === 'ready' ? 'partial' : result.dataStatus,
      status: incompleteConstraintData && result.status === 'ready' ? 'degraded' : result.status,
      exposureConstraintChecks: exposureCheck.checks,
      warnings: unique([...result.warnings, ...(incompleteConstraintData ? ['Exposure constraints cannot be fully verified because disclosure coverage is incomplete'] : [])]),
      limitations: unique([...result.limitations, ...exposureCheck.limitations]),
    };
  }
  return {
    ...result,
    dataStatus: 'partial',
    feasible: false,
    status: 'degraded',
    candidateTrades: result.trades,
    trades: [],
    exposureConstraintChecks: exposureCheck.checks,
    violations: [...(result.violations || []), ...exposureCheck.violations],
    warnings: unique([...result.warnings, 'Projected weights breach portfolio exposure constraints; executable candidates were withheld']),
    limitations: unique([...result.limitations, ...exposureCheck.limitations, 'Exposure caps are validation gates; this module does not silently relax them']),
  };
}

export function buildPortfolioOptimizationReport({
  holdings = [],
  cash = 0,
  disclosures = [],
  analyses = [],
  targetWeights = null,
  constraints = {},
  fees = {},
  stressScenarios = [],
  asOf = null,
  now = null,
  hiddenConcentrationThreshold = 0.1,
} = {}) {
  const normalized = normalizePortfolioHoldings(holdings, { cash });
  const normalizedDisclosures = normalizePortfolioDisclosures(disclosures);
  const exposure = computePortfolioExposures(normalized.rows, normalizedDisclosures.records);
  const overlap = computeHoldingsOverlap(normalized.rows, normalizedDisclosures.records, { hiddenConcentrationThreshold });
  const contributions = computeRiskContributions(normalized.rows, analyses);
  const stress = computeStressScenarios(normalized.rows, normalizedDisclosures.records, stressScenarios, { cash: normalized.cash });
  const optimization = optimizeRebalance({ positions: normalized.rows, cash: normalized.cash, targetWeights, constraints, fees, disclosuresByCode: normalizedDisclosures.records });
  const warnings = unique([
    ...normalized.warnings,
    ...normalizedDisclosures.warnings,
    ...Object.values(exposure).flatMap((section) => section.warnings),
    ...overlap.warnings,
    ...contributions.warnings,
    ...stress.warnings,
    ...optimization.warnings,
  ]);
  const limitations = unique([
    ...normalized.limitations,
    ...Object.values(exposure).flatMap((section) => section.limitations),
    ...overlap.limitations,
    ...contributions.limitations,
    ...stress.limitations,
    ...optimization.limitations,
  ]);
  const statuses = [normalized.dataStatus, ...Object.values(exposure).map((section) => section.dataStatus), overlap.dataStatus, contributions.dataStatus, stress.dataStatus, optimization.dataStatus];
  const dataStatus = !normalized.rows.length ? 'unavailable' : statuses.every((status) => status === 'ready') ? 'ready' : 'partial';
  return {
    contractVersion: 'portfolio-professional-contract-v1',
    dataStatus,
    asOf: parseDate(asOf),
    generatedAt: parseDate(now || new Date().toISOString()),
    versions: { module: PORTFOLIO_ANALYTICS_VERSION, methodology: PORTFOLIO_ANALYTICS_METHODOLOGY, disclosurePolicy: 'unknown-remains-unknown-v1' },
    portfolio: {
      totalValue: round(normalized.totalValue),
      investedValue: round(normalized.investedValue),
      cash: round(normalized.cash),
      cashWeight: normalized.totalValue ? round(normalized.cash / normalized.totalValue) : null,
      positions: normalized.rows.map((row) => ({ code: row.code, name: row.name, value: round(row.value), weight: round(row.currentWeight) })),
    },
    exposures: exposure,
    holdingsDisclosure: overlap,
    contributions,
    stress,
    optimization,
    warnings,
    limitations,
  };
}

