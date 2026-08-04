import { TtlCache } from '../lib/cache.js';
import { upstreamError } from '../lib/errors.js';
import { DEFAULT_FUND_UNIVERSE, universeByCode } from './universe.js';
import { parseAssignments, parseJsonOrJsonp } from './remote-script.js';

const detailCache = new TtlCache({ ttlMs: 30 * 60_000, maxEntries: 80, namespace: 'eastmoney-detail' });
const quoteCache = new TtlCache({ ttlMs: 15 * 60_000, maxEntries: 80, namespace: 'eastmoney-quote' });
const searchCache = new TtlCache({ ttlMs: 10 * 60_000, maxEntries: 100, namespace: 'eastmoney-search' });
const CODE_PATTERN = /^\d{6}$/;
const ETF_CODE_PATTERN = /^(15|16|51|52|56|58)/;
const SOURCE_HEALTH = { requests: 0, failures: 0, lastSuccessAt: null, lastFailureAt: null, lastError: null };
const FUND_SOURCE = Object.freeze({
  id: 'eastmoney-public',
  label: '东方财富公开数据',
  licensed: false,
  refreshCadence: '日频，以上游披露为准',
});

function finitePositive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function isoDate(timestamp) {
  const date = new Date(Number(timestamp));
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

function dateTimestamp(date) {
  const timestamp = new Date(`${date}T00:00:00Z`).getTime();
  return Number.isNaN(timestamp) ? null : timestamp;
}

function roundRatio(value) {
  return Number.isFinite(value) ? Math.round(value * 1_000_000) / 1_000_000 : null;
}

async function fetchText(url, { timeoutMs = 10_000 } = {}) {
  if (!(url instanceof URL) || url.protocol !== 'https:') {
    throw new TypeError('Only HTTPS upstream URLs are allowed');
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  SOURCE_HEALTH.requests += 1;
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        accept: 'application/json,text/javascript,*/*;q=0.8',
        'user-agent': 'FundResearchWeb/1.1 (research-only)',
        referer: 'https://fund.eastmoney.com/',
      },
    });
    if (!response.ok) throw upstreamError('Fund data service returned an error', { status: response.status });
    SOURCE_HEALTH.lastSuccessAt = new Date().toISOString();
    SOURCE_HEALTH.lastError = null;
    return await response.text();
  } catch (error) {
    SOURCE_HEALTH.failures += 1;
    SOURCE_HEALTH.lastFailureAt = new Date().toISOString();
    SOURCE_HEALTH.lastError = String(error?.message || error);
    if (error instanceof Error && error.code === 'UPSTREAM_ERROR') throw error;
    const reason = error?.name === 'AbortError' ? 'request timed out' : error?.message;
    throw upstreamError('Could not reach the fund data service', { reason });
  } finally {
    clearTimeout(timeout);
  }
}

function getUniverseFund(code) {
  return universeByCode.get(code) || null;
}

export function isExchangeTradedFund(code, category = '') {
  const known = getUniverseFund(code);
  if (known?.category === 'ETF') return true;
  return /(?:^|[ -])(ETF|ETF联接)(?:$|[ -])/i.test(String(category));
}

function normalizeFundHistory(netWorth, accumulated) {
  if (!Array.isArray(netWorth) || netWorth.length < 30) {
    throw upstreamError('Fund history did not contain enough observations');
  }

  const accumulatedByTime = new Map(
    (Array.isArray(accumulated) ? accumulated : [])
      .filter((row) => Array.isArray(row) && row.length >= 2)
      .map((row) => [Number(row[0]), finitePositive(row[1])]),
  );
  const seen = new Set();
  const rows = [];
  for (const item of netWorth) {
    if (!item || typeof item !== 'object') continue;
    const timestamp = Number(item.x);
    const date = isoDate(timestamp);
    const unitNav = finitePositive(item.y);
    const accumulatedNav = accumulatedByTime.get(timestamp) || null;
    if (!date || !unitNav || seen.has(date)) continue;
    seen.add(date);
    rows.push({
      date,
      timestamp,
      unitNav,
      accumulatedNav,
      providerDailyChange: finiteNumber(item.equityReturn),
      distribution: typeof item.unitMoney === 'string' && item.unitMoney ? item.unitMoney : null,
    });
  }
  rows.sort((left, right) => left.timestamp - right.timestamp);
  if (rows.length < 30) throw upstreamError('Fund history could not be normalized');

  const accumulatedCoverage = rows.filter((row) => row.accumulatedNav !== null).length / rows.length;
  const navBasis = accumulatedCoverage === 1 ? 'accumulated_nav' : 'unit_nav';
  let previousNav = null;
  const outlierDates = [];
  const history = rows.map((row) => {
    const nav = navBasis === 'accumulated_nav' ? row.accumulatedNav : row.unitNav;
    const computedDailyChange = previousNav ? nav / previousNav - 1 : null;
    previousNav = nav;
    if (computedDailyChange !== null && Math.abs(computedDailyChange) > 0.2) outlierDates.push(row.date);
    return {
      date: row.date,
      timestamp: row.timestamp,
      nav,
      unitNav: row.unitNav,
      accumulatedNav: row.accumulatedNav,
      dailyChange: computedDailyChange,
      providerDailyChange: row.providerDailyChange === null ? null : row.providerDailyChange / 100,
      distribution: row.distribution,
      close: null,
      volume: null,
    };
  });
  const warnings = [];
  if (navBasis === 'unit_nav') warnings.push('累计净值不完整，收益与指标统一按单位净值计算。');
  if (outlierDates.length) warnings.push(`检测到 ${outlierDates.length} 个单日变动超过 20% 的数据点，可能包含拆分或上游修正。`);
  return {
    history,
    navBasis,
    quality: {
      observations: history.length,
      accumulatedCoverage: roundRatio(accumulatedCoverage),
      outlierDates: outlierDates.slice(-12),
      warnings,
    },
  };
}

function etfExchange(code) {
  return String(code).startsWith('5') ? '1' : '0';
}

function normalizeEtfKlines(payload) {
  const data = payload?.data;
  const rows = Array.isArray(data?.klines) ? data.klines : [];
  const seen = new Set();
  const history = [];
  for (const value of rows) {
    const fields = String(value).split(',');
    const date = fields[0];
    const close = finitePositive(fields[2]);
    const timestamp = dateTimestamp(date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !timestamp || !close || seen.has(date)) continue;
    seen.add(date);
    history.push({
      date,
      timestamp,
      nav: close,
      unitNav: null,
      accumulatedNav: null,
      dailyChange: finiteNumber(fields[8]) === null ? null : finiteNumber(fields[8]) / 100,
      providerDailyChange: finiteNumber(fields[8]) === null ? null : finiteNumber(fields[8]) / 100,
      distribution: null,
      close,
      volume: finiteNumber(fields[5]),
      turnover: finiteNumber(fields[10]),
    });
  }
  history.sort((left, right) => left.timestamp - right.timestamp);
  if (history.length < 30) throw upstreamError('ETF price history did not contain enough observations');
  const outlierDates = history.filter((row) => row.dailyChange !== null && Math.abs(row.dailyChange) > 0.2).map((row) => row.date);
  return {
    name: typeof data?.name === 'string' && data.name.trim() ? data.name.trim() : null,
    history,
    quality: {
      observations: history.length,
      accumulatedCoverage: null,
      outlierDates: outlierDates.slice(-12),
      warnings: outlierDates.length ? [`检测到 ${outlierDates.length} 个 ETF 单日变动超过 20% 的数据点。`] : [],
    },
  };
}

export async function getMarketPriceHistory(code) {
  return quoteCache.getOrLoad(code, async () => {
    const url = new URL('https://push2his.eastmoney.com/api/qt/stock/kline/get');
    url.search = new URLSearchParams({
      secid: `${etfExchange(code)}.${code}`,
      fields1: 'f1,f2,f3,f4,f5,f6',
      fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61',
      klt: '101',
      fqt: '1',
      beg: '19900101',
      end: '20500101',
    }).toString();
    let payload;
    try {
      payload = JSON.parse(await fetchText(url, { timeoutMs: 10_000 }));
    } catch (error) {
      if (error?.code === 'UPSTREAM_ERROR') throw error;
      throw upstreamError('ETF price service returned invalid data');
    }
    return normalizeEtfKlines(payload);
  });
}

function readString(value, keys) {
  if (!value || typeof value !== 'object') return null;
  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return null;
}

function normalizeFundMetadata(values) {
  const managers = Array.isArray(values.Data_currentFundManager)
    ? values.Data_currentFundManager.map((item) => readString(item, ['name', 'MGRNAME', 'managerName'])).filter(Boolean).slice(0, 3)
    : [];
  const allocation = Array.isArray(values.Data_assetAllocation) ? values.Data_assetAllocation.at(-1) : null;
  const scale = Array.isArray(values.Data_fluctuationScale) ? values.Data_fluctuationScale.at(-1) : null;
  return {
    managers,
    latestScale: readString(scale, ['y', 'value', 'SCALE']) || null,
    allocationDate: readString(allocation, ['date', 'x', 'FSRQ']) || null,
    sourceFieldsAvailable: [
      managers.length ? 'manager' : null,
      scale ? 'scale' : null,
      allocation ? 'allocation' : null,
    ].filter(Boolean),
  };
}

function normalizeDetail(code, values) {
  const known = getUniverseFund(code);
  const name = typeof values.fS_name === 'string' && values.fS_name.trim()
    ? values.fS_name.trim()
    : known?.name || code;
  const category = known?.category || '未分类';
  const normalized = normalizeFundHistory(values.Data_netWorthTrend, values.Data_ACWorthTrend);
  const instrumentType = isExchangeTradedFund(code, category) ? 'etf' : 'fund';
  return {
    fund: {
      code,
      name,
      category,
      officialRiskLevel: known?.riskLevel || null,
      instrumentType,
      source: FUND_SOURCE.label,
    },
    history: normalized.history,
    navBasis: normalized.navBasis,
    dataQuality: normalized.quality,
    metadata: normalizeFundMetadata(values),
    source: FUND_SOURCE,
    fetchedAt: new Date().toISOString(),
  };
}

export async function getFundDetail(code) {
  if (!CODE_PATTERN.test(code)) throw new TypeError('Fund code must contain exactly six digits');
  return detailCache.getOrLoad(code, async () => {
    const url = new URL(`https://fund.eastmoney.com/pingzhongdata/${code}.js`);
    url.searchParams.set('v', String(Date.now()));
    const source = await fetchText(url);
    const values = parseAssignments(source, [
      'fS_name',
      'fS_code',
      'Data_netWorthTrend',
      'Data_ACWorthTrend',
      'Data_currentFundManager',
      'Data_assetAllocation',
      'Data_fluctuationScale',
    ], {
      optionalNames: ['Data_currentFundManager', 'Data_assetAllocation', 'Data_fluctuationScale'],
    });
    if (values.fS_code !== undefined && String(values.fS_code) !== code) {
      throw upstreamError('Fund data code did not match the request');
    }
    const detail = normalizeDetail(code, values);
    if (detail.fund.instrumentType !== 'etf') return detail;

    try {
      const quote = await getMarketPriceHistory(code);
      detail.history = quote.history;
      detail.navBasis = 'market_close_price';
      detail.dataQuality = quote.quality;
      detail.fund.name = quote.name || detail.fund.name;
      detail.fund.priceSource = '东方财富公开 ETF 后复权日线';
    } catch (error) {
      detail.navBasis = 'fund_nav_fallback';
      detail.dataQuality.warnings.push('ETF 市场价格暂不可用，当前退回基金净值序列；不应用于盘中交易判断。');
      detail.fund.priceSource = null;
    }
    return detail;
  });
}

function localSearch(query) {
  const normalized = query.toLocaleLowerCase('zh-CN');
  return DEFAULT_FUND_UNIVERSE.filter((fund) =>
    fund.code.includes(normalized) || fund.name.toLocaleLowerCase('zh-CN').includes(normalized));
}

function normalizeSearchPayload(payload) {
  const rows = Array.isArray(payload?.Datas) ? payload.Datas : [];
  return rows
    .map((item) => ({
      code: String(item?.CODE || '').trim(),
      name: String(item?.NAME || '').trim(),
      category: String(item?.CATEGORYDESC || item?.CATEGORY || '基金'),
    }))
    .filter((item) => CODE_PATTERN.test(item.code) && item.name)
    .slice(0, 20);
}

export async function searchFunds(query) {
  const local = localSearch(query);
  return searchCache.getOrLoad(query.toLocaleLowerCase('zh-CN'), async () => {
    const url = new URL('https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx');
    url.search = new URLSearchParams({
      m: '10',
      t: '700',
      IsNeedBaseInfo: '0',
      IsNeedZTInfo: '0',
      key: query,
      _: String(Date.now()),
    }).toString();
    try {
      const remote = normalizeSearchPayload(parseJsonOrJsonp(await fetchText(url, { timeoutMs: 7_000 })));
      const merged = new Map([...local, ...remote].map((fund) => [fund.code, fund]));
      return [...merged.values()].slice(0, 20);
    } catch (error) {
      if (local.length) return local;
      throw error;
    }
  });
}

export function getDefaultUniverse() {
  return DEFAULT_FUND_UNIVERSE.map((fund) => ({ ...fund }));
}


export function getDataSourceHealth() {
  const failureRate = SOURCE_HEALTH.requests ? SOURCE_HEALTH.failures / SOURCE_HEALTH.requests : 0;
  const now = Date.now();
  const lastSuccessMs = SOURCE_HEALTH.lastSuccessAt ? Date.parse(SOURCE_HEALTH.lastSuccessAt) : NaN;
  const lastFailureMs = SOURCE_HEALTH.lastFailureAt ? Date.parse(SOURCE_HEALTH.lastFailureAt) : NaN;
  let status = 'unknown';
  if (SOURCE_HEALTH.requests === 0) status = 'unknown';
  else if (Number.isFinite(lastFailureMs) && (!Number.isFinite(lastSuccessMs) || lastFailureMs > lastSuccessMs)) status = 'degraded';
  else if (!Number.isFinite(lastSuccessMs) || now - lastSuccessMs > 24 * 60 * 60 * 1000) status = 'stale';
  else status = 'available';
  return {
    source: { ...FUND_SOURCE },
    status,
    checkedAt: new Date().toISOString(),
    requests: SOURCE_HEALTH.requests,
    failures: SOURCE_HEALTH.failures,
    failureRate: Math.round(failureRate * 10000) / 10000,
    lastSuccessAt: SOURCE_HEALTH.lastSuccessAt,
    lastFailureAt: SOURCE_HEALTH.lastFailureAt,
    lastError: SOURCE_HEALTH.lastError ? String(SOURCE_HEALTH.lastError).slice(0, 160) : null,
    caches: { detail: detailCache.snapshot(), quote: quoteCache.snapshot(), search: searchCache.snapshot() },
  };
}
export { normalizeFundHistory };