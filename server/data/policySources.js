const POLICY_CACHE_TTL_MS = 30 * 60_000;
const POLICY_STALE_TTL_MS = 24 * 60 * 60_000;
const DEFAULT_TIMEOUT_MS = 10_000;

function governmentSearchUrl({ department = '' } = {}) {
  const url = new URL('https://sousuo.www.gov.cn/search-gov/data');
  url.search = new URLSearchParams({
    t: department ? 'zhengcelibrary_bm' : 'zhengcelibrary',
    q: '',
    timetype: 'timeqb',
    sort: 'pubtime',
    sortType: '1',
    searchfield: 'title',
    p: '1',
    n: '18',
    type: 'gwyzcwjk',
    ...(department ? { bmfl: department } : {}),
  }).toString();
  return url.href;
}

export const POLICY_SOURCES = Object.freeze([
  Object.freeze({
    id: 'state-council',
    name: '国务院政策文件库',
    homeUrl: 'https://www.gov.cn/zhengce/',
    dataUrl: governmentSearchUrl(),
    format: 'government-json',
  }),
  Object.freeze({
    id: 'pbc',
    name: '中国人民银行货币政策',
    homeUrl: 'https://www.pbc.gov.cn/zhengcehuobisi/',
    dataUrl: 'https://www.pbc.gov.cn/zhengcehuobisi/125207/125213/125431/125475/index.html',
    fallbackUrl: governmentSearchUrl({ department: '中国人民银行' }),
    format: 'html',
  }),
  Object.freeze({
    id: 'miit',
    name: '工业和信息化部动态',
    homeUrl: 'https://www.miit.gov.cn/xwfb/gxdt/index.html',
    dataUrl: 'https://www.miit.gov.cn/xwfb/gxdt/index.html',
    format: 'html',
  }),
]);

export const POLICY_HOST_ALLOWLIST = Object.freeze(new Set(POLICY_SOURCES.flatMap((source) => [
  source.homeUrl,
  source.dataUrl,
  source.fallbackUrl,
].filter(Boolean).map((value) => new URL(value).hostname))));

const cache = new Map();

function asDate(value = new Date()) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError('now must be a valid date');
  return date;
}

function safeErrorMessage(error) {
  if (error?.name === 'AbortError') return '请求超时';
  return String(error?.message || '上游政策页面暂时不可用').replace(/\s+/g, ' ').trim().slice(0, 180);
}

function decodeHtmlEntities(value) {
  const named = new Map([
    ['amp', '&'], ['quot', '"'], ['apos', "'"], ['#39', "'"],
    ['lt', '<'], ['gt', '>'], ['nbsp', ' '], ['ensp', ' '], ['emsp', ' '],
  ]);
  return String(value || '').replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    const normalized = entity.toLowerCase();
    if (named.has(normalized)) return named.get(normalized);
    const codePoint = normalized.startsWith('#x')
      ? Number.parseInt(normalized.slice(2), 16)
      : normalized.startsWith('#') ? Number.parseInt(normalized.slice(1), 10) : Number.NaN;
    return Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
      ? String.fromCodePoint(codePoint)
      : match;
  });
}

function plainText(value) {
  return decodeHtmlEntities(String(value || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[\u00a0\s]+/g, ' ')
    .trim();
}

function contentHash(value) {
  let hash = 0x811c9dc5;
  for (const character of String(value || '')) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function validIsoDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

function publishedDates(value, now = new Date()) {
  const text = plainText(value);
  const candidates = [];
  for (const match of text.matchAll(/(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?/g)) {
    const date = validIsoDate(Number(match[1]), Number(match[2]), Number(match[3]));
    if (date) candidates.push({ index: match.index, date });
  }
  for (const match of text.matchAll(/\b(20\d{2})(\d{2})(\d{2})\b/g)) {
    const date = validIsoDate(Number(match[1]), Number(match[2]), Number(match[3]));
    if (date) candidates.push({ index: match.index, date });
  }
  for (const match of text.matchAll(/(?:^|\s)(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?=\s|$)/g)) {
    const date = validIsoDate(asDate(now).getUTCFullYear(), Number(match[1]), Number(match[2]));
    if (date) candidates.push({ index: match.index, date });
  }
  return candidates.sort((left, right) => left.index - right.index);
}

export function extractPublishedDate(value, now = new Date()) {
  return publishedDates(value, now)[0]?.date || null;
}

function extractNearestPublishedDate(before, after, now) {
  const previous = publishedDates(before, now);
  if (previous.length) return previous.at(-1).date;
  return publishedDates(after, now)[0]?.date || null;
}
export function assertAllowedPolicyUrl(value) {
  const url = value instanceof URL ? new URL(value.href) : new URL(String(value));
  if (url.protocol !== 'https:') throw new TypeError('Policy source URL must use HTTPS');
  if (!POLICY_HOST_ALLOWLIST.has(url.hostname)) throw new TypeError('Policy source host is not allowlisted');
  if (url.username || url.password) throw new TypeError('Policy source URL must not contain credentials');
  return url;
}

function normalizePolicyLink(href, baseUrl) {
  if (!href || /^\s*(?:javascript:|data:|mailto:|#)/i.test(href)) return null;
  try {
    const url = new URL(decodeHtmlEntities(String(href).trim()), baseUrl);
    if (url.protocol === 'http:' && POLICY_HOST_ALLOWLIST.has(url.hostname)) url.protocol = 'https:';
    url.hash = '';
    return assertAllowedPolicyUrl(url).href;
  } catch {
    return null;
  }
}

function policyThemes(text) {
  const groups = [
    ['货币金融', /货币|利率|存款准备金|流动性|信贷|金融|资本市场|逆回购|中期借贷便利/],
    ['科技创新', /科技|创新|人工智能|算力|芯片|半导体|软件|数据/],
    ['先进制造', /制造|工业|设备更新|专精特新|机器人|航空|船舶/],
    ['绿色能源', /绿色|低碳|新能源|光伏|风电|储能|电力/],
    ['消费民生', /消费|以旧换新|养老|医疗|教育|就业|住房/],
    ['对外开放', /外贸|出口|进口|开放|外资|跨境/],
  ];
  return groups.filter(([, pattern]) => pattern.test(text)).map(([label]) => label);
}

function usableTitle(value) {
  const title = plainText(value).replace(/^[·•\-–—|]+|[·•\-–—|]+$/g, '').trim();
  if (title.length < 6 || title.length > 180) return null;
  if (/^(首页|更多|下一页|上一页|政策|新闻|政务公开|当前位置|网站地图|返回顶部)/.test(title)) return null;
  return title;
}

function assertKnownSource(source) {
  if (!source || !POLICY_SOURCES.some((item) => item.id === source.id && item.homeUrl === source.homeUrl)) {
    throw new TypeError('source must be one of POLICY_SOURCES');
  }
  return source;
}

function publishedDateFromGovernmentItem(item) {
  const direct = extractPublishedDate(item?.pubtimeStr || item?.publishtime || item?.deploytime || '');
  if (direct) return direct;
  const timestamp = Number(item?.pubtime);
  if (!Number.isFinite(timestamp)) return null;
  const milliseconds = timestamp < 10_000_000_000 ? timestamp * 1000 : timestamp;
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

function governmentLists(payload) {
  const search = payload?.searchVO || payload?.data?.searchVO || payload?.result?.searchVO;
  if (!search || typeof search !== 'object') return [];
  const values = [];
  if (Array.isArray(search.listVO)) values.push(...search.listVO);
  if (search.catMap && typeof search.catMap === 'object') {
    for (const category of Object.values(search.catMap)) {
      if (Array.isArray(category?.listVO)) values.push(...category.listVO);
    }
  }
  return values;
}

export function parseGovernmentPolicyJson(payload, source, { maxItems = 18 } = {}) {
  assertKnownSource(source);
  if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 50) throw new RangeError('maxItems must be between 1 and 50');
  let parsed = payload;
  if (typeof payload === 'string') {
    try {
      parsed = JSON.parse(payload);
    } catch {
      throw new TypeError('Government policy endpoint returned invalid JSON');
    }
  }
  const items = governmentLists(parsed);
  const found = [];
  const seen = new Set();
  for (const item of items) {
    const title = usableTitle(item?.title);
    const url = normalizePolicyLink(item?.url, source.homeUrl);
    const publishedAt = publishedDateFromGovernmentItem(item);
    if (!title || !url || !publishedAt || seen.has(url)) continue;
    seen.add(url);
    const summary = plainText(item?.summary) || null;
    const agency = plainText(item?.puborg) || source.name;
    const documentNumber = plainText(item?.pcode) || null;
    found.push({
      id: url,
      title,
      summary,
      url,
      publishedAt,
      agency,
      documentNumber,
      themes: policyThemes(`${title} ${summary || ''}`),
      contentHash: contentHash(`${title}|${summary || ''}|${publishedAt}|${agency}|${documentNumber || ''}`),
      freshness: 'fresh',
      source: {
        id: source.id,
        name: source.name,
        homeUrl: source.homeUrl,
        dataUrl: source.dataUrl,
      },
    });
  }
  return found
    .sort((left, right) => right.publishedAt.localeCompare(left.publishedAt) || left.title.localeCompare(right.title, 'zh-CN'))
    .slice(0, maxItems);
}

export function parsePolicyHtml(html, source, { now = new Date(), maxItems = 12 } = {}) {
  assertKnownSource(source);
  if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 50) throw new RangeError('maxItems must be between 1 and 50');
  const baseUrl = assertAllowedPolicyUrl(source.homeUrl);
  const input = String(html || '');
  const anchorPattern = /<a\b([^>]*?)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))([^>]*)>([\s\S]*?)<\/a>/gi;
  const found = [];
  const seen = new Set();
  let match;
  while ((match = anchorPattern.exec(input)) !== null) {
    const url = normalizePolicyLink(match[2] || match[3] || match[4], baseUrl);
    const attributes = `${match[1] || ''} ${match[5] || ''}`;
    const titleAttribute = attributes.match(/\btitle\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
    const title = usableTitle(titleAttribute?.[1] || titleAttribute?.[2] || match[6]);
    if (!url || !title) continue;
    const before = input.slice(Math.max(0, match.index - 220), match.index);
    const after = input.slice(anchorPattern.lastIndex, Math.min(input.length, anchorPattern.lastIndex + 220));
    const publishedAt = extractNearestPublishedDate(before + ' ' + match[6], after, now);
    if (!publishedAt || seen.has(url)) continue;
    seen.add(url);
    const agency = source.name;
    found.push({
      id: url,
      title,
      url,
      publishedAt,
      agency,
      documentNumber: null,
      themes: policyThemes(title),
      summary: null,
      contentHash: contentHash(`${title}|${publishedAt}|${agency}`),
      freshness: 'fresh',
      source: {
        id: source.id,
        name: source.name,
        homeUrl: source.homeUrl,
        dataUrl: source.dataUrl,
      },
    });
  }
  return found
    .sort((left, right) => right.publishedAt.localeCompare(left.publishedAt) || left.title.localeCompare(right.title, 'zh-CN'))
    .slice(0, maxItems);
}

function dynamicUnitRequests(payload, pageUrl) {
  const requests = [];
  const scriptPattern = /<script\b([^>]*)>/gi;
  let scriptMatch;
  while ((scriptMatch = scriptPattern.exec(String(payload || ''))) !== null) {
    const attributes = scriptMatch[1] || '';
    const url = attributes.match(/\burl\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
    const queryData = attributes.match(/\bqueryData\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
    if (!url || !queryData) continue;
    let endpoint;
    try {
      endpoint = assertAllowedPolicyUrl(new URL(url[1] || url[2] || url[3], pageUrl));
    } catch {
      continue;
    }
    const rawQuery = String(queryData[1] || queryData[2] || queryData[3] || '').replace(/&quot;/gi, '"');
    let parsedQuery;
    try {
      parsedQuery = JSON.parse(rawQuery.replace(/'/g, '"'));
    } catch {
      continue;
    }
    if (!parsedQuery || typeof parsedQuery !== 'object' || Array.isArray(parsedQuery)) continue;
    const requestUrl = new URL(endpoint.href);
    for (const [key, value] of Object.entries(parsedQuery)) {
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        requestUrl.searchParams.set(key, String(value));
      }
    }
    requests.push(requestUrl.href);
  }
  return [...new Set(requests)];
}

function parseDynamicUnitPayload(payload, source, options) {
  let parsed;
  try {
    parsed = JSON.parse(String(payload || ''));
  } catch {
    return [];
  }
  const html = parsed?.data?.html;
  return typeof html === 'string' ? parsePolicyHtml(html, source, options) : [];
}
async function fetchText(url, { fetchImpl, timeoutMs }) {
  const safeUrl = assertAllowedPolicyUrl(url);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(safeUrl, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        accept: 'application/json,text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) FundResearchWeb/1.3',
      },
    });
    if (!response?.ok) throw new Error(`官方页面返回 HTTP ${response?.status || 'unknown'}`);
    if (response.url) assertAllowedPolicyUrl(response.url);
    return await response.text();
  } finally {
    clearTimeout(timeout);
  }
}

function parseSourcePayload(payload, source, requestUrl, options) {
  const url = new URL(requestUrl);
  const isGovernmentJson = url.hostname === 'sousuo.www.gov.cn';
  if (isGovernmentJson && !String(payload).trimStart().startsWith('<')) {
    return parseGovernmentPolicyJson(payload, source, options);
  }
  return parsePolicyHtml(payload, source, options);
}

export async function fetchPolicySource(source, {
  fetchImpl = globalThis.fetch,
  now = new Date(),
  forceRefresh = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxItems = 12,
  cacheTtlMs = POLICY_CACHE_TTL_MS,
  staleTtlMs = POLICY_STALE_TTL_MS,
} = {}) {
  assertKnownSource(source);
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function');
  if (!Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > 60_000) throw new RangeError('timeoutMs must be between 100 and 60000');
  const timestamp = asDate(now);
  const nowMs = timestamp.getTime();
  const cached = cache.get(source.id);
  if (!forceRefresh && cached && nowMs < cached.expiresAt) {
    return { ...cached.value, status: 'cached', freshness: 'fresh', cache: { state: 'fresh', fetchedAt: cached.value.retrievedAt } };
  }

  const failures = [];
  const urls = [...new Set([source.dataUrl || source.homeUrl, source.fallbackUrl].filter(Boolean))];
  for (const requestUrl of urls) {
    try {
      const payload = await fetchText(requestUrl, { fetchImpl, timeoutMs });
      let items = parseSourcePayload(payload, source, requestUrl, { now: timestamp, maxItems });
      if (!items.length && source.id === 'miit') {
        for (const dynamicUrl of dynamicUnitRequests(payload, requestUrl)) {
          try {
            const dynamicPayload = await fetchText(dynamicUrl, { fetchImpl, timeoutMs });
            items = parseDynamicUnitPayload(dynamicPayload, source, { now: timestamp, maxItems });
            if (items.length) break;
          } catch (error) {
            failures.push({ url: dynamicUrl, message: safeErrorMessage(error) });
          }
        }
      }
      if (!items.length) throw new Error('官方页面未返回可核验标题、日期和链接');
      const value = {
        source: {
          id: source.id,
          name: source.name,
          homeUrl: source.homeUrl,
          dataUrl: requestUrl,
        },
        status: 'ready',
        freshness: 'fresh',
        retrievedAt: timestamp.toISOString(),
        items: items.map((item) => ({ ...item, retrievedAt: timestamp.toISOString() })),
        error: null,
        attempts: failures.length + 1,
        cache: { state: 'network', fetchedAt: timestamp.toISOString() },
      };
      cache.set(source.id, { value, fetchedAt: nowMs, expiresAt: nowMs + cacheTtlMs });
      return value;
    } catch (error) {
      failures.push({ url: requestUrl, message: safeErrorMessage(error) });
    }
  }

  const failureMessage = failures.map((failure) => `${new URL(failure.url).hostname}: ${failure.message}`).join('；').slice(0, 360);
  if (cached && nowMs - cached.fetchedAt <= staleTtlMs) {
    return {
      ...cached.value,
      status: 'stale-cache',
      freshness: 'stale',
      error: failureMessage,
      attempts: failures.length,
      items: cached.value.items.map((item) => ({ ...item, freshness: 'stale' })),
      cache: { state: 'stale', fetchedAt: cached.value.retrievedAt },
    };
  }
  return {
    source: {
      id: source.id,
      name: source.name,
      homeUrl: source.homeUrl,
      dataUrl: source.dataUrl || source.homeUrl,
    },
    status: 'unavailable',
    freshness: 'unavailable',
    retrievedAt: timestamp.toISOString(),
    items: [],
    error: failureMessage || '官方页面暂时不可用',
    attempts: failures.length,
    cache: { state: 'miss', fetchedAt: null },
  };
}

export async function fetchPolicyDigest(options = {}) {
  const timestamp = asDate(options.now || new Date());
  const sources = await Promise.all(POLICY_SOURCES.map((source) => fetchPolicySource(source, { ...options, now: timestamp })));
  const items = sources.flatMap((result) => result.items.map((item) => ({ ...item, retrievedAt: result.retrievedAt })));
  const deduplicated = [...new Map(items.map((item) => [item.url, item])).values()]
    .sort((left, right) => right.publishedAt.localeCompare(left.publishedAt) || left.title.localeCompare(right.title, 'zh-CN'));
  return {
    generatedAt: timestamp.toISOString(),
    status: sources.every((source) => source.status === 'unavailable')
      ? 'unavailable'
      : sources.some((source) => source.status === 'unavailable' || source.status === 'stale-cache') ? 'partial' : 'ready',
    items: deduplicated,
    sources,
    failures: sources.filter((source) => source.status === 'unavailable').map((source) => ({ source: source.source, message: source.error })),
    disclaimer: '仅收录官方页面中可核验标题、发布日期和原文链接；未抓取到不代表当日没有政策发布。',
  };
}

export function clearPolicySourceCache() {
  cache.clear();
}
