import { clamp, round } from './math.js';

/**
 * Portfolio-level analytics that deliberately keeps unknown disclosure data
 * unknown. This module is pure: it does not call a data source or place trades.
 */
export const PORTFOLIO_ANALYTICS_VERSION = 'portfolio-optimization-v1';
export const PORTFOLIO_ANALYTICS_METHODOLOGY = 'weighted-exposure-with-constrained-rebalance-candidate';

const EPSILON = 1e-8;
const DEFAULT_HIDDEN_CONCENTRATION_THRESHOLD = 0.1;
const CASH_CODE = '__CASH__';
const DIMENSIONS = ['assets', 'industries', 'regions', 'styles'];
const DIMENSION_ALIASES = {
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

function positive(value) {
  const number = finite(value);
  return number !== null && number >= 0 ? number : null;
}

function normalizeCode(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function dedupe(values) {
  return [...new Set(values.filter(Boolean))];
}

function firstFinite(...values) {
  for (const value of values) {
    const number = finite(value);
    if (number !== null) return number;
  }
  return null;
}

function firstPresent(...values) {
  for (const value of values) {
    if (value !== null && value !== undefined && value !== '') return value;
  }
  return null;
}

function parseWeight(value) {
  if (typeof value === 'string') {
    const source = value.trim();
    if (!source) return { value: null, warning: 'empty weight' };
    if (source.endsWith('%')) {
      const percentage = finite(source.slice(0, -1));
      return percentage !== null && percentage >= 0 && percentage <= 100
        ? { value: percentage / 100, warning: null }
        : { value: null, warning: 'invalid percentage weight' };
    }
    value = finite(source);
  }
  const number = finite(value);
  if (number === null || number < 0) return { value: null, warning: 'invalid weight' };
  if (number <= 1) return { value: number, warning: null };
  // Numeric percentage values are accepted only in the unambiguous [1, 100] range.
  if (number <= 100) return { value: number / 100, warning: 'numeric percentage converted to decimal' };
  return { value: null, warning: 'weight exceeds 100%' };
}

function dateValue(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : String(value);
}

function statusFromCoverage({ validCount, invalidCount, coverageRatio, explicitStatus }) {
  if (!validCount) return 'unavailable';
  if (explicitStatus === 'unavailable') return 'unavailable';
  if (explicitStatus === 'partial' || invalidCount > 0 || coverageRatio < 1 - 1e-6) return 'partial';
  return 'ready';
}

function sourceForDimension(record, dimension) {
  const aliases = DIMENSION_ALIASES[dimension] || [dimension];
  for (const key of aliases) {
    if (record && record[key] !== undefined && record[key] !== null) return record[key];
    if (record?.exposures && record.exposures[key] !== undefined && record.exposures[key] !== null) return record.exposures[key];
  }
  return null;
}

function extractEntryLabel(item, fallback = '') {
  if (item && typeof item === 'object') {
    return String(firstPresent(item.key, item.id, item.code, item.name, item.label, fallback) || '').trim();
  }
  return String(item ?? fallback).trim();
}

function extractEntryWeight(item) {
  if (item && typeof item === 'object') return firstPresent(item.weight, item.value, item.pct, item.percent, item.ratio);
  return null;
}

function entriesFromSource(source) {
  if (Array.isArray(source)) return source;
  if (source && typeof source === 'object') {
    return Object.entries(source).map(([key, value]) => {
      if (value && typeof value === 'object' && !Array.isArray(value)) return { key, ...value };
      return { key, weight: value };
    });
  }
  return [];
}

/**
 * Normalize one exposure dimension. `normalizedWeight` is used for aggregate
 * calculations, while `reportedWeight` remains the source value. A sum below
 * one is never silently filled with a fabricated "other" category.
 */
export function normalizeExposure(source, { dimension = 'unknown', asOf = null, status = null } = {}) {
  if (source === null || source === undefined) {
    return {
      dimension,
      dataStatus: 'unavailable',
      asOf: dateValue(asOf),
      items: [],
      reportedWeight: null,
      coverageRatio: 0,
      uncoveredWeight: null,
      warnings: [`${dimension} exposure disclosure is unavailable`],
      limitations: [`No ${dimension} exposure was supplied; aggregate exposure is not inferred`],
      version: PORTFOLIO_ANALYTICS_VERSION,
    };
  }
  const warnings = [];
  const limitations = [];
  const grouped = new Map();
  let invalidCount = 0;
  for (const entry of entriesFromSource(source)) {
    const label = extractEntryLabel(entry);
    const parsed = parseWeight(extractEntryWeight(entry));
    if (!label || parsed.value === null) {
      invalidCount += 1;
      if (parsed.warning) warnings.push(`${dimension}: ${parsed.warning}`);
      continue;
    }
    if (parsed.warning) warnings.push(`${dimension}: ${parsed.warning}`);
    grouped.set(label, (grouped.get(label) || 0) + parsed.value);
  }
  const reportedWeight = [...grouped.values()].reduce((sum, value) => sum + value, 0);
  if (reportedWeight > 1 + 1e-6) warnings.push(`${dimension} reported weights exceed 100%; normalized only for comparison`);
  if (reportedWeight < 1 - 1e-6) limitations.push(`${dimension} disclosure covers ${(reportedWeight * 100).toFixed(2)}% only; remainder is unknown`);
  const denominator = reportedWeight > 0 ? reportedWeight : 1;
  const items = [...grouped.entries()]
    .map(([label, weight]) => ({ label, reportedWeight: round(weight), normalizedWeight: round(weight / denominator) }))
    .sort((a, b) => b.normalizedWeight - a.normalizedWeight || a.label.localeCompare(b.label));
  const explicitCoverage = source && !Array.isArray(source) && typeof source === 'object'
    ? parseWeight(firstPresent(source.coverageRatio, source.coverage, source.coveredWeight)).value
    : null;
  const coverageRatio = explicitCoverage === null ? clamp(reportedWeight, 0, 1) : clamp(explicitCoverage, 0, 1);
  if (explicitCoverage === null && reportedWeight === 0) limitations.push(`${dimension} has no valid disclosure rows`);
  const dataStatus = statusFromCoverage({ validCount: items.length, invalidCount, coverageRatio, explicitStatus: status || source?.dataStatus });
  return {
    dimension,
    dataStatus,
    asOf: dateValue(asOf || source?.asOf || source?.reportDate),
    items,
    reportedWeight: round(reportedWeight),
    coverageRatio: round(coverageRatio),
    uncoveredWeight: round(Math.max(0, 1 - coverageRatio)),
    warnings: dedupe(warnings),
    limitations: dedupe(limitations),
    version: PORTFOLIO_ANALYTICS_VERSION,
  };
}

function underlyingSource(record) {
  return firstPresent(record?.holdings, record?.topHoldings, record?.positions, record?.underlyingHoldings);
}

export function normalizeHoldingsDisclosure(source, { code = '', asOf = null } = {}) {
  if (source === null || source === undefined) {
    return {
      code: normalizeCode(code),
      dataStatus: 'unavailable',
      asOf: dateValue(asOf),
      rows: [],
      reportedWeight: null,
      coverageRatio: 0,
      warnings: ['underlying holdings disclosure is unavailable'],
      limitations: ['No underlying holding is fabricated when disclosure is missing'],
      version: PORTFOLIO_ANALYTICS_VERSION,
    };
  }
  const rows = [];
  const warnings = [];
  const limitations = [];
  let invalidCount = 0;
  for (const entry of entriesFromSource(source)) {
    const securityId = extractEntryLabel(entry);
    const parsed = parseWeight(extractEntryWeight(entry));
    if (!securityId || parsed.value === null) {
      invalidCount += 1;
      if (parsed.warning) warnings.push(`holdings: ${parsed.warning}`);
      continue;
    }
    if (parsed.warning) warnings.push(`holdings: ${parsed.warning}`);
    rows.push({
      securityId,
      name: entry && typeof entry === 'object' ? firstPresent(entry.name, entry.securityName, securityId) : securityId,
      reportedWeight: round(parsed.value),
      normalizedWeight: null,
      reportDate: dateValue(firstPresent(entry?.reportDate, entry?.asOf, asOf)),
      source: firstPresent(entry?.source, null),
    });
  }
  const grouped = new Map();
  for (const row of rows) grouped.set(row.securityId, (grouped.get(row.securityId) || 0) + row.reportedWeight);
  const reportedWeight = [...grouped.values()].reduce((sum, value) => sum + value, 0);
  const denominator = reportedWeight > 0 ? reportedWeight : 1;
  const normalizedRows = [...grouped.entries()].map(([securityId, weight]) => {
    const first = rows.find((row) => row.securityId === securityId);
    return {
      securityId,
      name: first?.name || securityId,
      reportedWeight: round(weight),
      normalizedWeight: round(weight / denominator),
      reportDate: first?.reportDate || null,
      source: first?.source || null,
    };
  }).sort((a, b) => b.normalizedWeight - a.normalizedWeight || a.securityId.localeCompare(b.securityId));
  if (reportedWeight > 1 + 1e-6) warnings.push('underlying holdings reported weights exceed 100%; normalized only for comparison');
  if (reportedWeight < 1 - 1e-6) limitations.push(`underlying holdings cover ${(reportedWeight * 100).toFixed(2)}% only; remainder is unknown`);
  if (normalizedRows.some((row) => !row.reportDate)) limitations.push('one or more holding rows have no report/announcement date');
  const coverageRatio = clamp(reportedWeight, 0, 1);
  return {
    code: normalizeCode(code),
    dataStatus: statusFromCoverage({ validCount: normalizedRows.length, invalidCount, coverageRatio, explicitStatus: source?.dataStatus }),
    asOf: dateValue(asOf || source?.asOf || source?.reportDate),
    rows: normalizedRows,
    reportedWeight: round(reportedWeight),
    coverageRatio: round(coverageRatio),
    uncoveredWeight: round(Math.max(0, 1 - coverageRatio)),
    warnings: dedupe(warnings),
    limitations: dedupe(limitations),
    version: PORTFOLIO_ANALYTICS_VERSION,
  };
}

export function normalizePortfolioHoldings(holdings = [], { cash = 0 } = {}) {
  const warnings = [];
  const limitations = [];
  const rows = [];
  const duplicateCodes = new Set();
  const seenCodes = new Set();
  for (const input of Array.isArray(holdings) ? holdings : []) {
    const code = normalizeCode(firstPresent(input?.code, input?.fundCode, input?.id));
    if (!code) {
      warnings.push('holding without a fund code was ignored');
      continue;
    }
    if (seenCodes.has(code)) duplicateCodes.add(code);
    seenCodes.add(code);
    const directValue = positive(firstPresent(input?.marketValue, input?.currentValue, input?.value));
    const shares = positive(firstPresent(input?.shares, input?.units));
    const nav = positive(firstPresent(input?.latestNav, input?.nav, input?.unitNav));
    const value = directValue !== null ? directValue : shares !== null && nav !== null ? shares * nav : null;
    if (value === null || value <= 0) {
      warnings.push(`${code} has no valid current value and was excluded from portfolio weights`);
      continue;
    }
    const target = parseWeight(firstPresent(input?.targetWeight, input?.target));
    if (target.warning) warnings.push(`${code}: ${target.warning}`);
    rows.push({
      code,
      name: firstPresent(input?.name, input?.fundName, code),
      value,
      shares,
      nav,
      expectedReturn: parseWeight(firstPresent(input?.expectedReturn, input?.returnRate, input?.periodReturn)).value ?? finite(firstPresent(input?.expectedReturn, input?.returnRate, input?.periodReturn)),
      returnRate: parseWeight(firstPresent(input?.returnRate, input?.periodReturn, input?.returnPct)).value ?? finite(firstPresent(input?.returnRate, input?.periodReturn, input?.returnPct)),
      volatility: positive(firstPresent(input?.volatility, input?.annualizedVolatility, input?.risk?.annualizedVolatility)),
      drawdown: finite(firstPresent(input?.drawdown, input?.currentDrawdown)),
      targetWeight: target.value,
      metadata: input,
    });
  }
  if (duplicateCodes.size) warnings.push(`duplicate holdings were retained separately: ${[...duplicateCodes].join(', ')}`);
  const availableCash = positive(cash) ?? 0;
  const investedValue = rows.reduce((sum, row) => sum + row.value, 0);
  const totalValue = investedValue + availableCash;
  if (!totalValue) limitations.push('portfolio has no positive current value');
  const enriched = rows.map((row) => ({ ...row, currentWeight: totalValue ? row.value / totalValue : 0 }));
  return {
    rows: enriched,
    cash: availableCash,
    investedValue,
    totalValue,
    investedWeight: totalValue ? investedValue / totalValue : 0,
    dataStatus: enriched.length ? (warnings.length ? 'partial' : 'ready') : 'unavailable',
    warnings: dedupe(warnings),
    limitations: dedupe(limitations),
  };
}

function disclosureRecordMap(disclosures) {
  const map = new Map();
  for (const source of Array.isArray(disclosures) ? disclosures : []) {
    const code = normalizeCode(firstPresent(source?.code, source?.fundCode, source?.id));
    if (!code) continue;
    const asOf = dateValue(firstPresent(source?.asOf, source?.reportDate, source?.announcementDate));
    const exposures = {};
    for (const dimension of DIMENSIONS) exposures[dimension] = normalizeExposure(sourceForDimension(source, dimension), { dimension, asOf, status: source?.dataStatus });
    const underlying = normalizeHoldingsDisclosure(underlyingSource(source), { code, asOf });
    map.set(code, { code, asOf, source, exposures, underlying });
  }
  return map;
}

function aggregateDimension(dimension, positions, disclosuresByCode) {
  const sums = new Map();
  const missingCodes = [];
  const warnings = [];
  const limitations = [];
  let coveredValue = 0;
  let disclosedFunds = 0;
  const investedValue = positions.reduce((sum, item) => sum + item.value, 0);
  for (const position of positions) {
    const disclosure = disclosuresByCode.get(position.code)?.exposures?.[dimension];
    if (!disclosure || disclosure.dataStatus === 'unavailable') {
      missingCodes.push(position.code);
      continue;
    }
    disclosedFunds += 1;
    coveredValue += position.value * disclosure.coverageRatio;
    for (const item of disclosure.items) sums.set(item.label, (sums.get(item.label) || 0) + position.value * item.normalizedWeight);
    warnings.push(...disclosure.warnings);
    limitations.push(...disclosure.limitations);
  }
  const items = [...sums.entries()].map(([label, value]) => ({ label, value: round(value), weight: round(investedValue ? value / investedValue : 0) })).sort((a, b) => b.weight - a.weight || a.label.localeCompare(b.label));
  if (missingCodes.length) limitations.push(`${dimension} missing disclosures: ${dedupe(missingCodes).join(', ')}`);
  const coverageRatio = investedValue ? clamp(coveredValue / investedValue, 0, 1) : 0;
  const dataStatus = items.length ? (coverageRatio < 1 - 1e-6 || missingCodes.length ? 'partial' : 'ready') : 'unavailable';
  return {
    dimension,
    dataStatus,
    asOf: null,
    items,
    coverageRatio: round(coverageRatio),
    coveredValue: round(coveredValue),
    missingCodes: dedupe(missingCodes),
    disclosedFunds,
    totalFunds: positions.length,
    warnings: dedupe(warnings),
    limitations: dedupe(limitations),
    version: PORTFOLIO_ANALYTICS_VERSION,
  };
}

export function computePortfolioExposures(positions, disclosuresByCode) {
  const result = {};
  for (const dimension of DIMENSIONS) result[dimension] = aggregateDimension(dimension, positions, disclosuresByCode);
  return result;
}

export function computeHoldingsOverlap(positions, disclosuresByCode, { hiddenConcentrationThreshold = DEFAULT_HIDDEN_CONCENTRATION_THRESHOLD } = {}) {
  const securityByFund = new Map();
  let coveredValue = 0;
  const missingCodes = [];
  const warnings = [];
  const limitations = [];
  const investedValue = positions.reduce((sum, item) => sum + item.value, 0);
  for (const position of positions) {
    const disclosure = disclosuresByCode.get(position.code)?.underlying;
    if (!disclosure || disclosure.dataStatus === 'unavailable') {
      missingCodes.push(position.code);
      continue;
    }
    coveredValue += position.value * disclosure.coverageRatio;
    warnings.push(...disclosure.warnings);
    limitations.push(...disclosure.limitations);
    for (const row of disclosure.rows) {
      if (!securityByFund.has(row.securityId)) securityByFund.set(row.securityId, new Map());
      const fundMap = securityByFund.get(row.securityId);
      fundMap.set(position.code, (fundMap.get(position.code) || 0) + position.value * row.normalizedWeight);
    }
  }
  const securities = [...securityByFund.entries()].map(([securityId, fundMap]) => {
    const value = [...fundMap.values()].reduce((sum, item) => sum + item, 0);
    return { securityId, funds: [...fundMap.entries()].map(([code, fundValue]) => ({ code, value: round(fundValue), weight: round(investedValue ? fundValue / investedValue : 0) })), value: round(value), weight: round(investedValue ? value / investedValue : 0) };
  }).sort((a, b) => b.weight - a.weight || a.securityId.localeCompare(b.securityId));
  const pairwise = [];
  const codes = positions.map((item) => item.code);
  for (let index = 0; index < codes.length; index += 1) {
    for (let next = index + 1; next < codes.length; next += 1) {
      const left = codes[index];
      const right = codes[next];
      let overlapValue = 0;
      for (const fundMap of securityByFund.values()) {
        const leftValue = fundMap.get(left) || 0;
        const rightValue = fundMap.get(right) || 0;
        overlapValue += Math.min(leftValue, rightValue);
      }
      pairwise.push({ left, right, value: round(overlapValue), weight: round(investedValue ? overlapValue / investedValue : 0) });
    }
  }
  const threshold = parseWeight(hiddenConcentrationThreshold).value ?? DEFAULT_HIDDEN_CONCENTRATION_THRESHOLD;
  const hidden = securities.filter((item) => item.weight >= threshold).map((item) => ({ ...item, threshold: round(threshold) }));
  if (missingCodes.length) limitations.push(`underlying holdings missing disclosures: ${dedupe(missingCodes).join(', ')}`);
  if (hidden.length) warnings.push(`hidden concentration exceeds ${(threshold * 100).toFixed(1)}% for: ${hidden.map((item) => item.securityId).join(', ')}`);
  const coverageRatio = investedValue ? clamp(coveredValue / investedValue, 0, 1) : 0;
  return {
    dataStatus: securities.length ? (coverageRatio < 1 - 1e-6 || missingCodes.length ? 'partial' : 'ready') : 'unavailable',
    coverageRatio: round(coverageRatio),
    coveredValue: round(coveredValue),
    missingCodes: dedupe(missingCodes),
    securities,
    pairwise,
    hiddenConcentration: {
      threshold: round(threshold),
      items: hidden,
      top1Weight: securities[0]?.weight ?? null,
      top5Weight: round(securities.slice(0, 5).reduce((sum, item) => sum + item.weight, 0)),
      unknownWeight: round(Math.max(0, 1 - coverageRatio)),
    },
    warnings: dedupe(warnings),
    limitations: dedupe(limitations),
    version: PORTFOLIO_ANALYTICS_VERSION,
  };
}

function extractAnalysis(analysisByCode, code) {
  const analysis = analysisByCode.get(code) || {};
  const risk = analysis.metrics?.risk || analysis.risk || {};
  const forecast = analysis.forecastByHorizon?.[20] || analysis.forecasts?.find?.((item) => item.horizon === 20) || {};
  return {
    expectedReturn: firstFinite(analysis.expectedReturn, forecast.expectedReturn),
    returnRate: firstFinite(analysis.returnRate, analysis.periodReturn, analysis.returnPct),
    volatility: positive(firstPresent(analysis.volatility, risk.annualizedVolatility)),
    drawdown: finite(firstPresent(analysis.drawdown, risk.currentDrawdown, risk.maximumDrawdown)),
  };
}

export function computeRiskContributions(positions, analyses = []) {
  const analysisByCode = new Map((Array.isArray(analyses) ? analyses : []).map((item) => [normalizeCode(firstPresent(item?.code, item?.fund?.code, item?.fundCode)), item]));
  const rows = positions.map((position) => {
    const fallback = extractAnalysis(analysisByCode, position.code);
    const expectedReturn = firstFinite(position.expectedReturn, fallback.expectedReturn);
    const returnRate = firstFinite(position.returnRate, fallback.returnRate, expectedReturn);
    const volatility = firstFinite(position.volatility, fallback.volatility);
    return { code: position.code, name: position.name, weight: round(position.currentWeight), expectedReturn: expectedReturn === null ? null : round(expectedReturn), returnRate: returnRate === null ? null : round(returnRate), volatility: volatility === null ? null : round(volatility), returnContribution: returnRate === null ? null : round(position.currentWeight * returnRate), lossContribution: returnRate === null || returnRate >= 0 ? returnRate === null ? null : 0 : round(position.currentWeight * Math.abs(returnRate)), volatilityContributionRaw: volatility === null ? null : round(position.currentWeight * volatility) };
  });
  const validReturnRows = rows.filter((row) => row.returnContribution !== null);
  const validVolRows = rows.filter((row) => row.volatilityContributionRaw !== null);
  const totalVolatilityRaw = validVolRows.reduce((sum, row) => sum + row.volatilityContributionRaw, 0);
  const totalReturn = validReturnRows.reduce((sum, row) => sum + row.returnContribution, 0);
  const totalLoss = validReturnRows.reduce((sum, row) => sum + row.lossContribution, 0);
  const volatilityRows = rows.map((row) => ({ ...row, volatilityContribution: row.volatilityContributionRaw === null || !totalVolatilityRaw ? null : round(row.volatilityContributionRaw / totalVolatilityRaw) }));
  const missingReturns = rows.filter((row) => row.returnContribution === null).map((row) => row.code);
  const missingVolatility = rows.filter((row) => row.volatilityContributionRaw === null).map((row) => row.code);
  const warnings = [];
  const limitations = ['Risk contribution uses weighted standalone volatility because no covariance matrix was supplied'];
  if (missingReturns.length) limitations.push(`return contribution missing: ${missingReturns.join(', ')}`);
  if (missingVolatility.length) limitations.push(`volatility contribution missing: ${missingVolatility.join(', ')}`);
  if (missingReturns.length || missingVolatility.length) warnings.push('some contribution rows are unavailable; totals cover valid rows only');
  return {
    dataStatus: rows.length ? (missingReturns.length || missingVolatility.length ? 'partial' : 'ready') : 'unavailable',
    rows: volatilityRows,
    totalReturn: validReturnRows.length ? round(totalReturn) : null,
    totalLoss: validReturnRows.length ? round(totalLoss) : null,
    totalStandaloneVolatility: validVolRows.length ? round(totalVolatilityRaw) : null,
    missingReturns,
    missingVolatility,
    warnings: dedupe(warnings),
    limitations: dedupe(limitations),
    version: PORTFOLIO_ANALYTICS_VERSION,
  };
}

function normalizeShock(value) {
  const parsed = parseWeight(Math.abs(finite(value) ?? 2));
  if (parsed.value === null) return null;
  return (finite(value) < 0 ? -1 : 1) * parsed.value;
}

function resolveScenarioShock(position, scenario, exposuresByCode) {
  const direct = firstPresent(scenario?.shocksByCode?.[position.code], scenario?.shocks?.[position.code]);
  const directShock = direct === null ? null : normalizeShock(direct);
  if (directShock !== null) return { shock: directShock, covered: true, source: 'code' };
  const dimensionShocks = firstPresent(scenario?.assetShocks, scenario?.assets, scenario?.industryShocks, scenario?.industries, scenario?.regionShocks, scenario?.regions, scenario?.styleShocks, scenario?.styles);
  if (dimensionShocks && typeof dimensionShocks === 'object') {
    let weighted = 0;
    let covered = 0;
    const codeExposure = exposuresByCode.get(position.code);
    for (const dimension of DIMENSIONS) {
      const shockMap = scenario?.[`${dimension.slice(0, -1)}Shocks`] || scenario?.[dimension] || dimensionShocks;
      if (!shockMap || typeof shockMap !== 'object') continue;
      const disclosure = codeExposure?.[dimension];
      if (!disclosure || disclosure.dataStatus === 'unavailable') continue;
      for (const item of disclosure.items) {
        const shock = normalizeShock(shockMap[item.label]);
        if (shock !== null) {
          weighted += item.normalizedWeight * shock;
          covered += item.normalizedWeight;
        }
      }
    }
    if (covered > 0) return { shock: weighted / covered, covered: covered >= 1 - 1e-6, source: 'exposure' };
  }
  const fallback = firstPresent(scenario?.defaultShock, scenario?.shock);
  const fallbackShock = fallback === null ? null : normalizeShock(fallback);
  if (fallbackShock !== null) return { shock: fallbackShock, covered: true, source: 'default' };
  return { shock: null, covered: false, source: 'unavailable' };
}

export function computeStressScenarios(positions, disclosuresByCode, scenarios = [], { cash = 0 } = {}) {
  const exposuresByCode = new Map();
  for (const position of positions) exposuresByCode.set(position.code, disclosuresByCode.get(position.code)?.exposures || {});
  const totalValue = positions.reduce((sum, item) => sum + item.value, 0) + (positive(cash) ?? 0);
  const output = [];
  const warnings = [];
  const limitations = [];
  for (const scenario of Array.isArray(scenarios) ? scenarios : []) {
    let change = 0;
    let coveredValue = 0;
    const missingCodes = [];
    const shocks = [];
    for (const position of positions) {
      const resolved = resolveScenarioShock(position, scenario, exposuresByCode);
      shocks.push({ code: position.code, shock: resolved.shock === null ? null : round(resolved.shock), source: resolved.source });
      if (resolved.shock === null) {
        missingCodes.push(position.code);
        continue;
      }
      change += position.value * resolved.shock;
      coveredValue += position.value;
    }
    const cashShock = normalizeShock(firstPresent(scenario?.cashShock, 0));
    if (cashShock !== null && cash > 0) {
      change += cash * cashShock;
      coveredValue += cash;
    }
    const coveredRatio = totalValue ? clamp(coveredValue / totalValue, 0, 1) : 0;
    const dataStatus = output.length && missingCodes.length ? 'partial' : missingCodes.length ? 'partial' : shocks.length && shocks.every((item) => item.shock !== null) ? 'ready' : 'unavailable';
    if (missingCodes.length) limitations.push(`${scenario?.id || scenario?.label || 'scenario'} missing shocks: ${missingCodes.join(', ')}`);
    output.push({ id: firstPresent(scenario?.id, scenario?.label, `scenario-${output.length + 1}`), label: firstPresent(scenario?.label, scenario?.id, 'stress scenario'), dataStatus, shocks, coveredWeight: round(coveredRatio), unknownWeight: round(Math.max(0, 1 - coveredRatio)), change: round(change), changeRate: totalValue ? round(change / totalValue) : null, endingValue: totalValue ? round(totalValue + change) : null, missingCodes: dedupe(missingCodes), asOf: dateValue(firstPresent(scenario?.asOf, scenario?.reportDate)) });
  }
  if (!output.length) limitations.push('No stress scenario was supplied; no loss projection is fabricated');
  if (output.some((scenario) => scenario.dataStatus === 'partial')) warnings.push('some stress scenarios cover only part of the portfolio');
  return { dataStatus: output.length ? (output.some((scenario) => scenario.dataStatus === 'ready') ? output.some((scenario) => scenario.dataStatus === 'partial') ? 'partial' : 'ready' : 'partial') : 'unavailable', scenarios: output, warnings: dedupe(warnings), limitations: dedupe(limitations), version: PORTFOLIO_ANALYTICS_VERSION };
}

function mapWeights(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const result = new Map();
  const warnings = [];
  for (const [code, raw] of Object.entries(source)) {
    const parsed = parseWeight(raw);
    if (parsed.value === null) warnings.push(`${code}: invalid target weight`);
    else result.set(normalizeCode(code), parsed.value);
  }
  return { values: result, warnings };
}

function normalizedRate(value) {
  const parsed = parseWeight(value);
  return parsed.value;
}

function calculateFees(trades, fees = {}) {
  const buyRate = normalizedRate(firstPresent(fees.buyRate, fees.purchaseRate));
  const sellRate = normalizedRate(firstPresent(fees.sellRate, fees.redemptionRate));
  const flatFee = positive(firstPresent(fees.flatFee, fees.fixedFee)) ?? 0;
  const minimumFee = positive(firstPresent(fees.minimumFee, fees.minFee)) ?? 0;
  const unavailable = trades.some((trade) => trade.action === 'buy' && buyRate === null || trade.action === 'sell' && sellRate === null);
  if (unavailable) return { dataStatus: 'unavailable', total: null, rows: [], warnings: ['buy/sell fee rate is missing; fee is not set to zero'], limitations: ['Transaction cost cannot be estimated without applicable fee rates'] };
  const rows = trades.map((trade) => {
    const rate = trade.action === 'buy' ? buyRate : sellRate;
    const percentageFee = trade.grossValue * rate;
    const fee = trade.grossValue > 0 ? Math.max(percentageFee, minimumFee) + flatFee : 0;
    return { code: trade.code, action: trade.action, grossValue: round(trade.grossValue), rate: round(rate), fee: round(fee) };
  });
  return { dataStatus: 'ready', total: round(rows.reduce((sum, row) => sum + row.fee, 0)), rows, warnings: [], limitations: [] };
}

function addConstraintViolation(violations, code, target, minimum, maximum) {
  if (target < minimum - EPSILON) violations.push({ code, type: 'minimum', target: round(target), bound: round(minimum) });
  if (target > maximum + EPSILON) violations.push({ code, type: 'maximum', target: round(target), bound: round(maximum) });
}

/**
 * Produce constrained rebalance candidates. It returns a degraded candidate
 * when a target can be projected or turnover/cash must be reduced, and an
 * explicit unavailable result when the constraints themselves are infeasible.
 */
export function optimizeRebalance({ positions = [], cash = 0, targetWeights = null, constraints = {}, fees = {} } = {}) {
  const warnings = [];
  const limitations = [];
  if (!positions.length || !targetWeights) return { dataStatus: 'unavailable', feasible: false, status: 'unavailable', targetWeights: null, currentWeights: null, trades: [], fees: { dataStatus: 'unavailable', total: null, rows: [], warnings: ['target weights are unavailable'], limitations: [] }, warnings: ['No positions or target weights supplied'], limitations: ['No optimization candidate is fabricated'], versions: { module: PORTFOLIO_ANALYTICS_VERSION, methodology: PORTFOLIO_ANALYTICS_METHODOLOGY } };
  const targetMap = mapWeights(targetWeights);
  warnings.push(...targetMap.warnings);
  if (targetMap.warnings.length) return { dataStatus: 'unavailable', feasible: false, status: 'unavailable', targetWeights: null, currentWeights: null, trades: [], fees: { dataStatus: 'unavailable', total: null, rows: [], warnings: targetMap.warnings, limitations: [] }, warnings: dedupe(warnings), limitations: ['Invalid target weights cannot be projected safely'], versions: { module: PORTFOLIO_ANALYTICS_VERSION, methodology: PORTFOLIO_ANALYTICS_METHODOLOGY } };
  const availableCash = positive(cash) ?? 0;
  const totalValue = positions.reduce((sum, item) => sum + item.value, 0) + availableCash;
  if (!totalValue) return { dataStatus: 'unavailable', feasible: false, status: 'unavailable', targetWeights: null, currentWeights: null, trades: [], fees: { dataStatus: 'unavailable', total: null, rows: [], warnings: [], limitations: [] }, warnings: ['Portfolio value is unavailable'], limitations: ['Cannot calculate weights from zero value'], versions: { module: PORTFOLIO_ANALYTICS_VERSION, methodology: PORTFOLIO_ANALYTICS_METHODOLOGY } };
  const codes = dedupe([...positions.map((item) => item.code), ...targetMap.values.keys()]);
  const current = new Map(positions.map((item) => [item.code, item.currentWeight]));
  current.set(CASH_CODE, totalValue ? availableCash / totalValue : 0);
  const requested = new Map();
  for (const code of codes) requested.set(code, targetMap.values.has(code) ? targetMap.values.get(code) : current.get(code) || 0);
  const explicitCashTarget = targetMap.values.get(CASH_CODE);
  if (explicitCashTarget !== undefined) requested.set(CASH_CODE, explicitCashTarget);
  else requested.set(CASH_CODE, Math.max(0, 1 - [...requested.values()].reduce((sum, weight) => sum + weight, 0)));
  const minWeights = constraints.minWeights && typeof constraints.minWeights === 'object' ? constraints.minWeights : {};
  const maxWeights = constraints.maxWeights && typeof constraints.maxWeights === 'object' ? constraints.maxWeights : {};
  const defaultMin = normalizedRate(firstPresent(constraints.minWeight, 0)) ?? 0;
  const defaultMax = normalizedRate(firstPresent(constraints.maxWeight, 1)) ?? 1;
  const minCash = normalizedRate(firstPresent(constraints.minCashWeight, constraints.minCash)) ?? 0;
  const maxCash = normalizedRate(firstPresent(constraints.maxCashWeight, constraints.maxCash)) ?? 1;
  const bounds = new Map();
  const violations = [];
  for (const code of requested.keys()) {
    const minimum = code === CASH_CODE ? minCash : normalizedRate(minWeights[code]) ?? defaultMin;
    const maximum = code === CASH_CODE ? maxCash : normalizedRate(maxWeights[code]) ?? defaultMax;
    if (minimum > maximum + EPSILON) violations.push({ code, type: 'bounds', minimum: round(minimum), maximum: round(maximum) });
    bounds.set(code, { minimum, maximum });
  }
  const minSum = [...bounds.values()].reduce((sum, bound) => sum + bound.minimum, 0);
  const maxSum = [...bounds.values()].reduce((sum, bound) => sum + bound.maximum, 0);
  if (minSum > 1 + EPSILON || maxSum < 1 - EPSILON) violations.push({ type: 'global-bounds', minSum: round(minSum), maxSum: round(maxSum) });
  if (violations.length) {
    return { dataStatus: 'partial', feasible: false, status: 'degraded', targetWeights: Object.fromEntries(requested), currentWeights: Object.fromEntries(current), trades: [], fees: { dataStatus: 'unavailable', total: null, rows: [], warnings: [], limitations: [] }, violations, warnings: dedupe([...warnings, 'Optimization constraints are infeasible; no trade candidate was emitted']), limitations: ['Requested constraints cannot sum to 100%; relax bounds or add investable assets'], versions: { module: PORTFOLIO_ANALYTICS_VERSION, methodology: PORTFOLIO_ANALYTICS_METHODOLOGY } };
  }
  const projected = new Map();
  let projectedChanged = false;
  for (const [code, value] of requested) {
    const bound = bounds.get(code);
    const next = clamp(value, bound.minimum, bound.maximum);
    if (Math.abs(next - value) > EPSILON) projectedChanged = true;
    projected.set(code, next);
    addConstraintViolation(violations, code, value, bound.minimum, bound.maximum);
  }
  let sum = [...projected.values()].reduce((total, weight) => total + weight, 0);
  let residual = 1 - sum;
  const free = [...projected.keys()].filter((code) => projected.get(code) > bounds.get(code).minimum + EPSILON && projected.get(code) < bounds.get(code).maximum - EPSILON);
  if (Math.abs(residual) > EPSILON) {
    const candidates = [...projected.keys()].filter((code) => residual > 0 ? projected.get(code) < bounds.get(code).maximum - EPSILON : projected.get(code) > bounds.get(code).minimum + EPSILON);
    let remaining = Math.abs(residual);
    for (const code of candidates) {
      const bound = bounds.get(code);
      const room = residual > 0 ? bound.maximum - projected.get(code) : projected.get(code) - bound.minimum;
      const amount = Math.min(room, remaining);
      projected.set(code, projected.get(code) + (residual > 0 ? amount : -amount));
      remaining -= amount;
      if (remaining <= EPSILON) break;
    }
    if (remaining > EPSILON) {
      return { dataStatus: 'partial', feasible: false, status: 'degraded', targetWeights: Object.fromEntries(requested), currentWeights: Object.fromEntries(current), trades: [], fees: { dataStatus: 'unavailable', total: null, rows: [], warnings: [], limitations: [] }, violations: [{ type: 'projection', residual: round(residual), remaining: round(remaining) }], warnings: dedupe([...warnings, 'Target weights cannot be projected into the requested bounds']), limitations: ['No trade candidate emitted because normalized weights cannot sum to 100%'], versions: { module: PORTFOLIO_ANALYTICS_VERSION, methodology: PORTFOLIO_ANALYTICS_METHODOLOGY } };
    }
    projectedChanged = true;
  }
  sum = [...projected.values()].reduce((total, weight) => total + weight, 0);
  const rawDeltas = new Map([...projected.keys()].map((code) => [code, projected.get(code) - (current.get(code) || 0)]));
  const rawTurnover = [...rawDeltas.values()].reduce((total, delta) => total + Math.abs(delta), 0) / 2;
  const turnoverCap = normalizedRate(firstPresent(constraints.turnoverCap, constraints.maxTurnover));
  let scale = 1;
  if (turnoverCap !== null && rawTurnover > turnoverCap + EPSILON) {
    scale = turnoverCap / rawTurnover;
    projectedChanged = true;
    warnings.push(`Turnover cap limited candidate from ${(rawTurnover * 100).toFixed(2)}% to ${(turnoverCap * 100).toFixed(2)}%`);
  }
  const candidate = new Map([...projected.keys()].map((code) => [code, (current.get(code) || 0) + rawDeltas.get(code) * scale]));
  // Keep the candidate normalized after turnover scaling by assigning residual to cash when allowed.
  const candidateSum = [...candidate.values()].reduce((total, weight) => total + weight, 0);
  if (Math.abs(candidateSum - 1) > EPSILON && candidate.has(CASH_CODE)) candidate.set(CASH_CODE, candidate.get(CASH_CODE) + 1 - candidateSum);
  const trades = [];
  for (const code of candidate.keys()) {
    const delta = candidate.get(code) - (current.get(code) || 0);
    if (Math.abs(delta) <= EPSILON || code === CASH_CODE) continue;
    trades.push({ code, action: delta > 0 ? 'buy' : 'sell', targetWeight: round(candidate.get(code)), currentWeight: round(current.get(code) || 0), deltaWeight: round(delta), grossValue: round(Math.abs(delta) * totalValue) });
  }
  const feeReport = calculateFees(trades, fees);
  const buyGross = trades.filter((trade) => trade.action === 'buy').reduce((sumValue, trade) => sumValue + trade.grossValue, 0);
  const sellGross = trades.filter((trade) => trade.action === 'sell').reduce((sumValue, trade) => sumValue + trade.grossValue, 0);
  const buyFees = feeReport.rows.filter((row) => row.action === 'buy').reduce((sumValue, row) => sumValue + row.fee, 0);
  const sellFees = feeReport.rows.filter((row) => row.action === 'sell').reduce((sumValue, row) => sumValue + row.fee, 0);
  const cashAvailableAfterSales = availableCash + sellGross - sellFees;
  if (feeReport.dataStatus === 'ready' && buyGross + buyFees > cashAvailableAfterSales + 1e-6) {
    projectedChanged = true;
    warnings.push('Available cash is insufficient after estimated fees; candidate is informational only');
    limitations.push('Trade amounts were not auto-scaled because execution is not connected');
  }
  if (free.length === 0 && Math.abs(sum - 1) > EPSILON) limitations.push('No free weight bucket remained after bounds projection');
  if (projectedChanged) limitations.push('Target was projected or limited by constraints; review before simulated confirmation');
  return {
    dataStatus: feeReport.dataStatus === 'unavailable' ? 'partial' : projectedChanged || violations.length ? 'partial' : 'ready',
    feasible: true,
    status: projectedChanged || violations.length ? 'degraded' : 'ready',
    targetWeights: Object.fromEntries([...requested].map(([code, value]) => [code, round(value)])),
    projectedWeights: Object.fromEntries([...candidate].map(([code, value]) => [code, round(value)])),
    currentWeights: Object.fromEntries([...current].map(([code, value]) => [code, round(value)])),
    trades,
    turnover: { requested: round(rawTurnover), projected: round(rawTurnover * scale), cap: turnoverCap === null ? null : round(turnoverCap) },
    fees: feeReport,
    cashCheck: { availableBeforeSales: round(availableCash), availableAfterSales: round(cashAvailableAfterSales), requiredForBuys: feeReport.dataStatus === 'ready' ? round(buyGross + buyFees) : null, sufficient: feeReport.dataStatus === 'ready' ? buyGross + buyFees <= cashAvailableAfterSales + 1e-6 : null },
    constraints: { bounds: Object.fromEntries([...bounds].map(([code, bound]) => [code, { minimum: round(bound.minimum), maximum: round(bound.maximum) }])), turnoverCap: turnoverCap === null ? null : round(turnoverCap) },
    violations,
    warnings: dedupe(warnings),
    limitations: dedupe(limitations),
    versions: { module: PORTFOLIO_ANALYTICS_VERSION, methodology: PORTFOLIO_ANALYTICS_METHODOLOGY },
  };
}

export function buildPortfolioOptimizationReport({ holdings = [], cash = 0, disclosures = [], analyses = [], targetWeights = null, constraints = {}, fees = {}, stressScenarios = [], asOf = null, now = null, hiddenConcentrationThreshold = DEFAULT_HIDDEN_CONCENTRATION_THRESHOLD } = {}) {
  const normalized = normalizePortfolioHoldings(holdings, { cash });
  const disclosureMap = disclosureRecordMap(disclosures);
  const exposures = computePortfolioExposures(normalized.rows, disclosureMap);
  const overlap = computeHoldingsOverlap(normalized.rows, disclosureMap, { hiddenConcentrationThreshold });
  const contributions = computeRiskContributions(normalized.rows, analyses);
  const stress = computeStressScenarios(normalized.rows, disclosureMap, stressScenarios, { cash: normalized.cash });
  const optimization = optimizeRebalance({ positions: normalized.rows, cash: normalized.cash, targetWeights, constraints, fees });
  const warnings = dedupe([...normalized.warnings, ...Object.values(exposures).flatMap((item) => item.warnings), ...overlap.warnings, ...contributions.warnings, ...stress.warnings, ...optimization.warnings]);
  const limitations = dedupe([...normalized.limitations, ...Object.values(exposures).flatMap((item) => item.limitations), ...overlap.limitations, ...contributions.limitations, ...stress.limitations, ...optimization.limitations]);
  const sectionStatuses = [normalized.dataStatus, ...Object.values(exposures).map((item) => item.dataStatus), overlap.dataStatus, contributions.dataStatus, stress.dataStatus, optimization.dataStatus];
  const dataStatus = !normalized.rows.length ? 'unavailable' : sectionStatuses.includes('partial') || sectionStatuses.includes('unavailable') ? 'partial' : 'ready';
  return {
    contractVersion: 'portfolio-analytics-contract-v1',
    dataStatus,
    asOf: dateValue(asOf),
    generatedAt: dateValue(now),
    versions: { module: PORTFOLIO_ANALYTICS_VERSION, methodology: PORTFOLIO_ANALYTICS_METHODOLOGY },
    portfolio: { totalValue: round(normalized.totalValue), investedValue: round(normalized.investedValue), cash: round(normalized.cash), cashWeight: normalized.totalValue ? round(normalized.cash / normalized.totalValue) : null, positions: normalized.rows.map((row) => ({ code: row.code, name: row.name, value: round(row.value), weight: round(row.currentWeight) })) },
    exposures,
    holdingsDisclosure: overlap,
    contributions,
    stress,
    optimization,
    warnings,
    limitations,
  };
}

