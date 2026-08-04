const MARKET_CACHE_TTL_MS = 15 * 60_000;
const MARKET_STALE_TTL_MS = 12 * 60 * 60_000;
const DEFAULT_TIMEOUT_MS = 8_000;

export const GLOBAL_MARKET_SOURCE = Object.freeze({
  id: 'eastmoney-global-public',
  name: '东方财富全球市场公开行情',
  homeUrl: 'https://quote.eastmoney.com/',
  licensed: false,
  cadence: '日线收盘数据，以上游披露为准',
});

export const US_LEADERS = Object.freeze([
  Object.freeze({ id: 'NVDA', ticker: 'NVDA', code: 'NVDA', name: '英伟达', secid: '105.NVDA', market: 'US', timeZone: 'America/New_York', closeMinute: 16 * 60 + 15 }),
  Object.freeze({ id: 'TSLA', ticker: 'TSLA', code: 'TSLA', name: '特斯拉', secid: '105.TSLA', market: 'US', timeZone: 'America/New_York', closeMinute: 16 * 60 + 15 }),
  Object.freeze({ id: 'AAPL', ticker: 'AAPL', code: 'AAPL', name: '苹果', secid: '105.AAPL', market: 'US', timeZone: 'America/New_York', closeMinute: 16 * 60 + 15 }),
  Object.freeze({ id: 'MSFT', ticker: 'MSFT', code: 'MSFT', name: '微软', secid: '105.MSFT', market: 'US', timeZone: 'America/New_York', closeMinute: 16 * 60 + 15 }),
  Object.freeze({ id: 'AMZN', ticker: 'AMZN', code: 'AMZN', name: '亚马逊', secid: '105.AMZN', market: 'US', timeZone: 'America/New_York', closeMinute: 16 * 60 + 15 }),
]);

export const A_SHARE_INDICES = Object.freeze([
  Object.freeze({ id: 'CSI300', ticker: '000300', code: '000300', name: '沪深300', secid: '1.000300', market: 'CN', timeZone: 'Asia/Shanghai', closeMinute: 15 * 60 + 10 }),
  Object.freeze({ id: 'STAR50', ticker: '000688', code: '000688', name: '科创50', secid: '1.000688', market: 'CN', timeZone: 'Asia/Shanghai', closeMinute: 15 * 60 + 10 }),
  Object.freeze({ id: 'CHINEXT', ticker: '399006', code: '399006', name: '创业板指', secid: '0.399006', market: 'CN', timeZone: 'Asia/Shanghai', closeMinute: 15 * 60 + 10 }),
]);

export const GLOBAL_MARKET_HOST_ALLOWLIST = Object.freeze(new Set(['push2his.eastmoney.com']));

const instruments = new Map([...US_LEADERS, ...A_SHARE_INDICES].map((instrument) => [instrument.id, instrument]));
const cache = new Map();

function asDate(value = new Date()) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError('now must be a valid date');
  return date;
}

function finite(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function positive(value) {
  const number = finite(value);
  return number !== null && number > 0 ? number : null;
}

function safeErrorMessage(error) {
  if (error?.name === 'AbortError') return '请求超时';
  return String(error?.message || '全球市场行情暂时不可用').replace(/\s+/g, ' ').trim().slice(0, 180);
}

function zonedClock(now, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(asDate(now));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    minute: Number(values.hour) * 60 + Number(values.minute),
  };
}

export function isCompletedDailyBar(date, instrument, now = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return false;
  if (!instrument?.timeZone || !Number.isInteger(instrument.closeMinute)) throw new TypeError('instrument requires timeZone and closeMinute');
  const clock = zonedClock(now, instrument.timeZone);
  if (date < clock.date) return true;
  if (date > clock.date) return false;
  return clock.minute >= instrument.closeMinute;
}

export function assertAllowedMarketUrl(value) {
  const url = value instanceof URL ? new URL(value.href) : new URL(String(value));
  if (url.protocol !== 'https:') throw new TypeError('Market source URL must use HTTPS');
  if (!GLOBAL_MARKET_HOST_ALLOWLIST.has(url.hostname)) throw new TypeError('Market source host is not allowlisted');
  if (url.username || url.password) throw new TypeError('Market source URL must not contain credentials');
  return url;
}

function resolveInstrument(value) {
  const id = typeof value === 'string' ? value : value?.id;
  const instrument = instruments.get(id);
  if (!instrument) throw new TypeError(`Unsupported market instrument: ${id || 'unknown'}`);
  return instrument;
}

export function buildMarketHistoryUrl(value, historyDays = 320) {
  const instrument = resolveInstrument(value);
  if (!Number.isInteger(historyDays) || historyDays < 60 || historyDays > 1_500) throw new RangeError('historyDays must be between 60 and 1500');
  const url = new URL('https://push2his.eastmoney.com/api/qt/stock/kline/get');
  url.search = new URLSearchParams({
    secid: instrument.secid,
    fields1: 'f1,f2,f3,f4,f5,f6',
    fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61',
    klt: '101',
    fqt: '1',
    beg: '0',
    end: '20500101',
    lmt: String(historyDays),
  }).toString();
  return assertAllowedMarketUrl(url);
}

function normalizeKline(value) {
  const fields = String(value || '').split(',');
  const date = fields[0];
  const open = positive(fields[1]);
  const close = positive(fields[2]);
  const high = positive(fields[3]);
  const low = positive(fields[4]);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || close === null) return null;
  return {
    date,
    open,
    close,
    high,
    low,
    volume: finite(fields[5]),
    amount: finite(fields[6]),
    providerChangePct: finite(fields[8]),
    providerChange: finite(fields[9]),
  };
}

export function parseMarketHistoryPayload(payload, value, { now = new Date() } = {}) {
  const instrument = resolveInstrument(value);
  let parsed = payload;
  if (typeof payload === 'string') {
    try {
      parsed = JSON.parse(payload);
    } catch {
      throw new TypeError('Market source returned invalid JSON');
    }
  }
  const providerCode = String(parsed?.data?.code || '').trim().toUpperCase();
  if (providerCode && providerCode !== String(instrument.code).toUpperCase()) {
    throw new TypeError(`Market source code mismatch: expected ${instrument.code}, received ${providerCode}`);
  }
  const rows = Array.isArray(parsed?.data?.klines) ? parsed.data.klines : [];
  const normalized = rows.map(normalizeKline).filter(Boolean)
    .filter((row) => isCompletedDailyBar(row.date, instrument, now))
    .sort((left, right) => left.date.localeCompare(right.date));
  const unique = [...new Map(normalized.map((row) => [row.date, row])).values()];
  if (unique.length < 2) throw new RangeError('Market source did not contain enough completed daily bars');
  const history = unique.map((row, index) => {
    const previous = unique[index - 1]?.close;
    const computedReturn = previous ? row.close / previous - 1 : null;
    return {
      ...row,
      return: computedReturn,
      changePct: row.providerChangePct ?? (computedReturn === null ? null : computedReturn * 100),
    };
  });
  const latest = history.at(-1);
  return {
    id: instrument.id,
    ticker: instrument.ticker,
    code: instrument.code,
    name: String(parsed?.data?.name || '').trim() || instrument.name,
    market: instrument.market,
    status: 'ready',
    asOf: latest.date,
    session: 'completed_daily_close',
    latest: {
      close: latest.close,
      change: latest.return,
      changePct: latest.changePct,
    },
    history,
  };
}

async function fetchPayload(url, { fetchImpl, timeoutMs }) {
  const safeUrl = assertAllowedMarketUrl(url);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(safeUrl, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        accept: 'application/json,text/plain;q=0.8,*/*;q=0.5',
        'user-agent': 'FundResearchWeb/1.2 (research-only; low-frequency market monitor)',
        referer: 'https://quote.eastmoney.com/',
      },
    });
    if (!response?.ok) throw new Error(`行情接口返回 HTTP ${response?.status || 'unknown'}`);
    if (response.url) assertAllowedMarketUrl(response.url);
    return await response.text();
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchInstrumentHistory(value, {
  fetchImpl = globalThis.fetch,
  now = new Date(),
  forceRefresh = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  historyDays = 320,
  cacheTtlMs = MARKET_CACHE_TTL_MS,
  staleTtlMs = MARKET_STALE_TTL_MS,
} = {}) {
  const instrument = resolveInstrument(value);
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function');
  if (!Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > 60_000) throw new RangeError('timeoutMs must be between 100 and 60000');
  const timestamp = asDate(now);
  const nowMs = timestamp.getTime();
  const key = `${instrument.id}:${historyDays}`;
  const cached = cache.get(key);
  if (!forceRefresh && cached && nowMs < cached.expiresAt) {
    return { ...cached.value, status: 'cached', cache: { state: 'fresh', fetchedAt: cached.value.retrievedAt } };
  }
  const url = buildMarketHistoryUrl(instrument, historyDays);
  try {
    const payload = await fetchPayload(url, { fetchImpl, timeoutMs });
    const normalized = parseMarketHistoryPayload(payload, instrument, { now: timestamp });
    const valueResult = {
      ...normalized,
      retrievedAt: timestamp.toISOString(),
      source: { ...GLOBAL_MARKET_SOURCE, url: url.href, retrievedAt: timestamp.toISOString() },
      error: null,
      cache: { state: 'network', fetchedAt: timestamp.toISOString() },
    };
    cache.set(key, { value: valueResult, fetchedAt: nowMs, expiresAt: nowMs + cacheTtlMs });
    return valueResult;
  } catch (error) {
    if (cached && nowMs - cached.fetchedAt <= staleTtlMs) {
      return {
        ...cached.value,
        status: 'stale-cache',
        error: safeErrorMessage(error),
        cache: { state: 'stale', fetchedAt: cached.value.retrievedAt },
      };
    }
    return {
      id: instrument.id,
      ticker: instrument.ticker,
      code: instrument.code,
      name: instrument.name,
      market: instrument.market,
      status: 'unavailable',
      asOf: null,
      session: null,
      latest: null,
      history: [],
      retrievedAt: timestamp.toISOString(),
      source: { ...GLOBAL_MARKET_SOURCE, url: url.href, retrievedAt: timestamp.toISOString() },
      error: safeErrorMessage(error),
      cache: { state: 'miss', fetchedAt: null },
    };
  }
}

export async function fetchGlobalMarketData(options = {}) {
  const timestamp = asDate(options.now || new Date());
  const requested = [...US_LEADERS, ...A_SHARE_INDICES];
  const results = await Promise.all(requested.map((instrument) => fetchInstrumentHistory(instrument, { ...options, now: timestamp })));
  const usLeaders = results.filter((item) => item.market === 'US');
  const aShareIndices = results.filter((item) => item.market === 'CN');
  const failures = results.filter((item) => item.status === 'unavailable')
    .map((item) => ({ id: item.id, name: item.name, market: item.market, message: item.error, source: item.source }));
  return {
    generatedAt: timestamp.toISOString(),
    status: failures.length === results.length ? 'unavailable' : failures.length || results.some((item) => item.status === 'stale-cache') ? 'partial' : 'ready',
    usLeaders,
    aShareIndices,
    failures,
    sourcePolicy: {
      provider: GLOBAL_MARKET_SOURCE,
      completedBarsOnly: true,
      note: '行情只保留按各市场时区判定已经收盘的日线，不使用盘中未完成K线。',
    },
  };
}

export function clearGlobalMarketCache() {
  cache.clear();
}

