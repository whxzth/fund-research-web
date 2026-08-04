const JSON_HEADERS = { 'Content-Type': 'application/json' };
let sessionToken = null;
let sessionPromise = null;

async function loadSessionToken() {
  if (sessionToken) return sessionToken;
  if (!sessionPromise) {
    sessionPromise = fetch('/api/session', { headers: { Accept: 'application/json' } })
      .then(async (response) => {
        const payload = await response.json().catch(() => null);
        if (!response.ok || !payload?.data?.token) {
          throw new Error(payload?.error?.message || '无法建立本地研究会话');
        }
        sessionToken = String(payload.data.token);
        return sessionToken;
      })
      .finally(() => { sessionPromise = null; });
  }
  return sessionPromise;
}

async function request(path, options = {}, allowRetry = true) {
  const token = path === '/api/session' ? null : await loadSessionToken();
  const headers = {
    ...(options.body ? JSON_HEADERS : {}),
    ...(options.headers || {}),
  };
  if (token) headers['X-Fund-Research-Token'] = token;
  const response = await fetch(path, { ...options, headers });

  let payload;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (response.status === 401 && token && allowRetry) {
    sessionToken = null;
    return request(path, options, false);
  }
  if (!response.ok) {
    const nested = payload?.error;
    const message = nested?.message || payload?.message || (typeof nested === 'string' ? nested : '') || ('请求失败（' + response.status + '）');
    const error = new Error(message);
    error.status = response.status;
    error.code = nested?.code || null;
    throw error;
  }

  return payload?.data ?? payload;
}
export function fetchScreener({ risk = 'balanced', horizon = 20, codes = [], signal } = {}) {
  const params = new URLSearchParams({ risk, horizon: String(horizon) });
  const normalizedCodes = Array.isArray(codes)
    ? codes.map((code) => String(code).trim()).filter(Boolean)
    : [];
  if (normalizedCodes.length) params.set('codes', normalizedCodes.join(','));
  return request(`/api/screener?${params}`, { signal });
}

export function searchFunds(query, { signal } = {}) {
  const params = new URLSearchParams({ q: query.trim() });
  return request(`/api/funds/search?${params}`, { signal });
}

export function fetchFundAnalysis(code, { risk = 'balanced', benchmark = '', horizons = [], signal } = {}) {
  const params = new URLSearchParams({ risk });
  if (benchmark) params.set('benchmark', String(benchmark));
  if (Array.isArray(horizons) && horizons.length) params.set('horizons', horizons.join(','));
  return request(`/api/funds/${encodeURIComponent(code)}/analysis?${params}`, { signal });
}

export function runBacktest(config, { signal } = {}) {
  return request('/api/backtest', {
    method: 'POST',
    body: JSON.stringify(config),
    signal,
  });
}

export function formatApiError(error) {
  if (error?.name === 'AbortError') return '';
  if (error instanceof TypeError) return '无法连接数据服务，请确认本地服务已启动。';
  return error?.message || '数据暂时不可用，请稍后重试。';
}


export function fetchDailyMonitor({ refresh = false, signal } = {}) {
  const params = new URLSearchParams();
  if (refresh) params.set('refresh', '1');
  const query = params.toString();
  return request(`/api/monitor/daily${query ? `?${query}` : ''}`, { signal });
}

export function fetchMonitorSchedule({ signal } = {}) {
  return request('/api/monitor/schedule', { signal });
}

export function saveMonitorSchedule(schedule, { signal } = {}) {
  return request('/api/monitor/schedule', { method: 'PUT', body: JSON.stringify(schedule), signal });
}

export function fetchMonitorHistory({ limit = 14, signal } = {}) {
  const params = new URLSearchParams({ limit: String(limit) });
  return request(`/api/monitor/history?${params}`, { signal });
}

export function fetchMonitorHistoryReport(date, { signal } = {}) {
  return request('/api/monitor/history/' + encodeURIComponent(date), { signal });
}

export function fetchMonitorPortfolioAdvice({ holdings = [], riskProfile = 'balanced', cash = null, marketContext = null, signal } = {}) {
  return request('/api/monitor/portfolio', {
    method: 'POST',
    body: JSON.stringify({ holdings, riskProfile, cash, marketContext }),
    signal,
  });
}

export function fetchCrawlerStatus({ signal } = {}) {
  return request('/api/crawler/status', { signal });
}

export function fetchCrawlerResults({ query = '', type = '', limit = 100, offset = 0, signal } = {}) {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (query.trim()) params.set('q', query.trim());
  if (type) params.set('type', type);
  return request(`/api/crawler/results?${params}`, { signal });
}

export function fetchCrawlerCandidates(profile = 'both', { signal } = {}) {
  return request(`/api/crawler/candidates?profile=${encodeURIComponent(profile)}`, { signal });
}

export function fetchCrawlerFund(code, { signal } = {}) {
  return request(`/api/crawler/funds/${encodeURIComponent(code)}`, { signal });
}

export function syncCrawlerResult({ signal } = {}) {
  return request('/api/crawler/sync', { method: 'POST', signal });
}

export function startCrawler({ fields = 'TT_STANDARD', limit = null, resume = true, signal } = {}) {
  return request('/api/crawler/run', {
    method: 'POST',
    body: JSON.stringify({ fields, limit, resume }),
    signal,
  });
}
export function fetchPortfolioState({ signal } = {}) {
  return request('/api/portfolio/state', { signal });
}

export function savePortfolioState(state, { signal, revision } = {}) {
  const headers = revision === undefined || revision === null
    ? undefined
    : { 'If-Match': '"' + String(revision) + '"' };
  return request('/api/portfolio/state', { method: 'PUT', body: JSON.stringify(state), signal, headers });
}

export function exportPortfolioState({ signal } = {}) {
  return request('/api/portfolio/export', { signal });
}

export function importPortfolioState(state, { signal } = {}) {
  return request('/api/portfolio/import', { method: 'POST', body: JSON.stringify(state), signal });
}
export function fetchPortfolioBackups({ signal } = {}) {
  return request('/api/portfolio/backups', { signal });
}

export function restorePortfolioBackup(id, { signal } = {}) {
  return request('/api/portfolio/backups/' + encodeURIComponent(id) + '/restore', { method: 'POST', signal });
}

export function recordPortfolioTransaction(transaction, { signal } = {}) {
  return request('/api/portfolio/transactions', { method: 'POST', body: JSON.stringify(transaction), signal });
}

export function fetchDataHealth({ signal } = {}) {
  return request('/api/data/health', { signal });
}

export function fetchPortfolioRisk({ holdings = [], cash = 0, riskProfile = 'balanced', signal } = {}) {
  return request('/api/portfolio/risk', {
    method: 'POST',
    body: JSON.stringify({ holdings, cash, riskProfile }),
    signal,
  });
}
export function fetchDuePortfolioReminders({ date = '', signal } = {}) {
  const query = date ? `?date=${encodeURIComponent(date)}` : '';
  return request(`/api/portfolio/reminders/due${query}`, { signal });
}

export function dismissPortfolioReminder(id, { signal } = {}) {
  return request(`/api/portfolio/reminders/${encodeURIComponent(id)}/dismiss`, { method: 'POST', signal });
}
export function fetchForecastPerformance({ code = '', horizon = '', signal } = {}) {
  const params = new URLSearchParams();
  if (code) params.set('code', String(code));
  if (horizon) params.set('horizon', String(horizon));
  const query = params.toString();
  return request(`/api/performance/forecasts${query ? `?${query}` : ''}`, { signal });
}

export function recordForecastEvaluation(evaluation, { signal } = {}) {
  return request('/api/performance/forecasts', { method: 'POST', body: JSON.stringify(evaluation), signal });
}

export function fetchSourceCatalog({ signal } = {}) {
  return request('/api/data/sources', { signal });
}

export function fetchPortfolioProfessional({
  holdings = [],
  cash = 0,
  riskProfile = 'balanced',
  disclosures = [],
  targetWeights = null,
  constraints = {},
  fees = {},
  stressScenarios = [],
  signal,
} = {}) {
  return request('/api/portfolio/professional', {
    method: 'POST',
    body: JSON.stringify({
      holdings,
      cash,
      riskProfile,
      disclosures,
      targetWeights,
      constraints,
      fees,
      stressScenarios,
    }),
    signal,
  });
}

export function fetchFundDisclosures(code, { limit = 8, signal } = {}) {
  const params = new URLSearchParams({ limit: String(limit) });
  return request('/api/funds/' + encodeURIComponent(code) + '/disclosures?' + params, { signal });
}

export function saveFundDisclosure(code, disclosure, { signal } = {}) {
  return request('/api/funds/' + encodeURIComponent(code) + '/disclosures', {
    method: 'PUT',
    body: JSON.stringify(disclosure),
    signal,
  });
}

export function fetchRecentSignals(code, { limit = 24, signal } = {}) {
  return request('/api/signals/' + encodeURIComponent(code) + '?limit=' + encodeURIComponent(limit), { signal });
}

export function governSignals(payload, { signal } = {}) {
  return request('/api/signals/govern', {
    method: 'POST',
    body: JSON.stringify(payload),
    signal,
  });
}
