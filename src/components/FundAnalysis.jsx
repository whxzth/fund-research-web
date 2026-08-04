import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  CalendarDays,
  Check,
  ChevronDown,
  Download,
  Gauge,
  Search,
  ShieldAlert,
  Star,
  Target,
  TrendingUp,
} from 'lucide-react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { fetchFundAnalysis, formatApiError, searchFunds } from '../lib/apiAdapter.js';
import { fetchForecastPerformance } from '../lib/apiClient.js';
import PlanPanel from './PlanPanel.jsx';
import ProfessionalResearchPanel from './ProfessionalResearchPanel.jsx';
import {
  ChartTooltip,
  EmptyState,
  ErrorState,
  IconButton,
  LoadingState,
  RiskBadge,
  SegmentedControl,
  ToneBadge,
  ValueChange,
  formatNumber,
  formatPercent,
  normalizeTone,
} from './Common.jsx';

const RISK_OPTIONS = [
  { value: 'conservative', label: '稳健' },
  { value: 'balanced', label: '均衡' },
  { value: 'aggressive', label: '进取' },
];

const RANGE_OPTIONS = [
  { value: '6m', label: '6月' },
  { value: '1y', label: '1年' },
  { value: '3y', label: '3年' },
  { value: 'all', label: '全部' },
];

const BENCHMARK_OPTIONS = [
  { value: '', label: '不比较' },
  { value: '510300', label: '沪深300 ETF（代理）' },
  { value: '159915', label: '创业板 ETF（代理）' },
];

function finite(value, fallback = null) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function normalizeProbability(value) {
  const number = finite(value);
  if (number === null) return null;
  return number <= 1 ? number * 100 : number;
}

function normalizeSeries(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map((point) => ({
    ...point,
    date: point.date || point.navDate || point.tradeDate || point.x,
    nav: finite(point.nav ?? point.value ?? point.close ?? point.unitNav),
    ma20: finite(point.ma20 ?? point.MA20 ?? point.shortAverage),
    ma60: finite(point.ma60 ?? point.MA60 ?? point.longAverage),
    benchmark: finite(point.benchmark ?? point.benchmarkNav),
  })).filter((point) => point.date && point.nav !== null);
}

function normalizeForecasts(raw) {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return [];
  return Object.entries(raw).map(([key, value]) => ({
    horizon: value?.horizon || Number(String(key).replace(/\D/g, '')) || key,
    ...(value || {}),
  }));
}

function normalizeReasons(signal) {
  if (Array.isArray(signal?.reasons)) return signal.reasons;
  if (Array.isArray(signal?.rationale)) return signal.rationale;
  if (typeof signal?.rationale === 'string') return [signal.rationale];
  if (typeof signal?.reason === 'string') return [signal.reason];
  return [];
}

function filterSeriesByRange(series, range) {
  const observations = { '6m': 126, '1y': 252, '3y': 756 }[range];
  return observations ? series.slice(-observations) : series;
}

function optionalNumber(value, digits = 2, suffix = '') {
  return value === null || value === undefined || !Number.isFinite(Number(value)) ? '--' : String(formatNumber(value, digits)) + suffix;
}
function csvCell(value) {
  const text = String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function parseFundCodes(value) {
  const tokens = String(value || '').split(/[,，;；\s]+/).map((item) => item.trim()).filter(Boolean);
  const codes = [];
  const invalid = [];
  tokens.forEach((token) => {
    if (/^\d{6}$/.test(token)) codes.push(token);
    else invalid.push(token);
  });
  return { codes: [...new Set(codes)], invalid };
}

function AnalysisMetric({ label, value, change, note, icon: Icon }) {
  return (
    <div className="analysis-metric">
      <span className="analysis-metric-icon"><Icon size={17} /></span>
      <div>
        <small>{label}</small>
        {change ? <ValueChange value={value} /> : <strong className="numeric">{value}</strong>}
        <span>{note}</span>
      </div>
    </div>
  );
}

export default function FundAnalysis({ selectedFund, watchlist, onToggleWatch, onApplyPlan }) {
  const [code, setCode] = useState(selectedFund?.code || '');
  const [risk, setRisk] = useState('balanced');
  const [analysis, setAnalysis] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState(selectedFund?.name || selectedFund?.code || '');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [batchCodes, setBatchCodes] = useState([]);
  const [batchMessage, setBatchMessage] = useState('');
  const [range, setRange] = useState('1y');
  const [benchmarkCode, setBenchmarkCode] = useState('510300');
  const [horizonText, setHorizonText] = useState('5,20,60,252');
  const [requestedHorizons, setRequestedHorizons] = useState([5, 20, 60, 252]);
  const [forecastPerformance, setForecastPerformance] = useState(null);
  const searchBoxRef = useRef(null);
  const analysisRequestRef = useRef(0);
  const searchRequestRef = useRef(0);

  useEffect(() => {
    if (!selectedFund?.code) return;
    setCode(String(selectedFund.code));
    setQuery(selectedFund.name || String(selectedFund.code));
    setBatchCodes([]);
    setBatchMessage('');
  }, [selectedFund]);

  const loadAnalysis = useCallback((signal) => {
    if (!code) return;
    const requestId = analysisRequestRef.current + 1;
    analysisRequestRef.current = requestId;
    setLoading(true);
    setError('');
    setAnalysis(null);
    fetchFundAnalysis(code, { risk, benchmark: benchmarkCode, horizons: requestedHorizons, signal })
      .then((data) => {
        if (!signal?.aborted && requestId === analysisRequestRef.current) setAnalysis(data || null);
      })
      .catch((requestError) => {
        if (signal?.aborted || requestId !== analysisRequestRef.current) return;
        const message = formatApiError(requestError);
        if (message) setError(message);
      })
      .finally(() => {
        if (!signal?.aborted && requestId === analysisRequestRef.current) setLoading(false);
      });
  }, [benchmarkCode, code, requestedHorizons, risk]);

  useEffect(() => {
    if (!code) return undefined;
    const controller = new AbortController();
    loadAnalysis(controller.signal);
    return () => controller.abort();
  }, [code, loadAnalysis]);

  useEffect(() => {
    const performanceCode = analysis?.fund?.code;
    if (!performanceCode) {
      setForecastPerformance(null);
      return undefined;
    }
    const controller = new AbortController();
    fetchForecastPerformance({ code: performanceCode, signal: controller.signal })
      .then((data) => setForecastPerformance(data || null))
      .catch((requestError) => {
        if (requestError?.name !== 'AbortError') setForecastPerformance(null);
      });
    return () => controller.abort();
  }, [analysis?.dataVersion, analysis?.fund?.code]);

  useEffect(() => {
    const keyword = query.trim();
    const parsedCodes = parseFundCodes(keyword);
    const multiCodeInput = parsedCodes.codes.length > 1 || (parsedCodes.codes.length && parsedCodes.invalid.length);
    if (!searchOpen || keyword.length < 2 || multiCodeInput || keyword === analysis?.fund?.name || keyword === code) {
      setSearchResults([]);
      return undefined;
    }
    const controller = new AbortController();
    const requestId = searchRequestRef.current + 1;
    searchRequestRef.current = requestId;
    const timer = window.setTimeout(() => {
      setSearching(true);
      searchFunds(keyword, { signal: controller.signal })
        .then((data) => {
          if (!controller.signal.aborted && requestId === searchRequestRef.current) {
            setSearchResults(Array.isArray(data?.items) ? data.items : []);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted && requestId === searchRequestRef.current) setSearchResults([]);
        })
        .finally(() => {
          if (!controller.signal.aborted && requestId === searchRequestRef.current) setSearching(false);
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [analysis?.fund?.name, code, query, searchOpen]);

  useEffect(() => {
    function closeSearch(event) {
      if (!searchBoxRef.current?.contains(event.target)) setSearchOpen(false);
    }
    document.addEventListener('pointerdown', closeSearch);
    return () => document.removeEventListener('pointerdown', closeSearch);
  }, []);

  const fund = analysis?.fund || selectedFund || {};
  const metrics = analysis?.metrics || {};
  const indicators = analysis?.indicators || {};
  const signal = analysis?.signal || {};
  const series = useMemo(() => normalizeSeries(analysis?.series || analysis?.history), [analysis]);
  const visibleSeries = useMemo(() => filterSeriesByRange(series, range), [range, series]);
  const forecasts = useMemo(
    () => normalizeForecasts(analysis?.forecasts || analysis?.forecast?.horizons || analysis?.forecast),
    [analysis],
  );
  const readyForecasts = forecasts.filter((forecast) => forecast.status === 'ready');
  const reasons = normalizeReasons(signal);
  const cautions = Array.isArray(signal.cautions) ? signal.cautions : [];
  const dataStatus = analysis?.dataStatus || {};
  const metadata = analysis?.metadata || {};
  const crawlerData = analysis?.crawlerData || null;
  const benchmark = analysis?.benchmark || {};
  const watched = (watchlist || []).some((item) => String(item.code) === String(fund.code || code));
  const signalTone = normalizeTone(signal.tone, signal.label);

  function exportSeries() {
    if (!analysis || !visibleSeries.length) return;
    const rows = [
      ['基金代码', fund.code || code],
      ['基金名称', fund.name || ''],
      ['数据截至', analysis.asOf || ''],
      ['分析口径', dataStatus.basisLabel || ''],
      [],
      ['日期', '分析值', '20日均线', '60日均线', 'RSI', 'MACD柱'],
      ...visibleSeries.map((point) => [point.date, point.nav, point.ma20, point.ma60, point.rsi14, point.macdHistogram]),
    ];
    const csv = `\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\n')}`;
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${fund.code || code}-基金分析.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  function selectSearchResult(item) {
    setCode(String(item.code));
    setQuery(item.name || String(item.code));
    setSearchOpen(false);
    setSearchResults([]);
    setBatchCodes([]);
    setBatchMessage('');
  }

  function selectBatchCode(nextCode) {
    setCode(nextCode);
    setQuery(nextCode);
    setSearchOpen(false);
    setSearchResults([]);
  }

  function submitSearch(event) {
    event.preventDefault();
    const parsedCodes = parseFundCodes(query);
    if (parsedCodes.codes.length > 1) {
      if (parsedCodes.codes.length > 50) {
        setBatchMessage('一次最多识别 50 只基金，请分批处理。');
        return;
      }
      setBatchCodes(parsedCodes.codes);
      setBatchMessage(parsedCodes.invalid.length
        ? `已识别 ${parsedCodes.codes.length} 只基金；已忽略 ${parsedCodes.invalid.length} 项非代码内容。`
        : `已识别 ${parsedCodes.codes.length} 只基金。`);
      selectBatchCode(parsedCodes.codes[0]);
      return;
    }

    const exact = searchResults.find((item) => String(item.code) === query.trim());
    if (exact) selectSearchResult(exact);
    else if (parsedCodes.codes.length === 1 && !parsedCodes.invalid.length) {
      setBatchCodes([]);
      setBatchMessage('');
      setCode(parsedCodes.codes[0]);
      setSearchOpen(false);
    } else if (searchResults[0]) selectSearchResult(searchResults[0]);
  }

  return (
    <div className="view-stack">
      <section className="analysis-search-bar">
        <form className="analysis-search" onSubmit={submitSearch} ref={searchBoxRef}>
          <label className="field-label" htmlFor="analysis-search">选择基金</label>
          <div className="search-field search-field-large">
            <Search size={17} />
            <input
              id="analysis-search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setSearchOpen(true);
              }}
              onFocus={() => setSearchOpen(true)}
              placeholder="基金名称，或粘贴逗号分隔的六位代码"
              autoComplete="off"
            />
            <button type="submit" aria-label="搜索基金"><ChevronDown size={16} /></button>
          </div>
          {searchOpen && query.trim().length >= 2 ? (
            <div className="search-popover">
              {searching ? <span className="search-message">正在搜索…</span> : null}
              {!searching && searchResults.length === 0 ? <span className="search-message">输入六位基金代码可直接分析</span> : null}
              {searchResults.map((item) => (
                <button type="button" key={item.code} onClick={() => selectSearchResult(item)}>
                  <span><strong>{item.name}</strong><small>{item.type || '基金'}</small></span>
                  <b className="numeric">{item.code}</b>
                </button>
              ))}
            </div>
          ) : null}
          {batchMessage ? <span className="analysis-batch-message" role="status">{batchMessage}</span> : null}
        </form>
        <div className="toolbar-group">
          <span className="field-label">风险偏好</span>
          <SegmentedControl label="风险偏好" value={risk} options={RISK_OPTIONS} onChange={setRisk} />
        </div>
        <label className="toolbar-group benchmark-select" htmlFor="analysis-benchmark">
          <span className="field-label">比较基准</span>
          <select id="analysis-benchmark" value={benchmarkCode} onChange={(event) => setBenchmarkCode(event.target.value)}>
            {BENCHMARK_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="toolbar-group horizon-editor" htmlFor="analysis-horizons">
          <span className="field-label">预测周期</span>
          <div className="horizon-editor-control"><input id="analysis-horizons" value={horizonText} onChange={(event) => setHorizonText(event.target.value)} placeholder="5,20,60,252" /><button type="button" onClick={() => { const next = [...new Set(horizonText.split(/[,，;；\s]+/).map(Number).filter((value) => Number.isInteger(value) && value >= 3 && value <= 252))].slice(0, 6).sort((a, b) => a - b); if (next.length) setRequestedHorizons(next); }}>应用</button></div>
        </label>
      </section>

      {batchCodes.length > 1 ? (
        <section className="analysis-batch-strip" aria-label="批量基金选择">
          <span className="analysis-batch-label">批量基金 {batchCodes.length} 只</span>
          <div className="analysis-batch-codes">
            {batchCodes.map((batchCode) => {
              const active = batchCode === code;
              return (
                <button
                  className={active ? 'active' : ''}
                  type="button"
                  key={batchCode}
                  onClick={() => selectBatchCode(batchCode)}
                  aria-pressed={active}
                >
                  <span className="numeric">{batchCode}</span>
                  {active ? <Check size={13} /> : null}
                </button>
              );
            })}
          </div>
        </section>
      ) : null}

      {!code ? (
        <section className="data-panel">
          <EmptyState title="请选择一只基金" detail="可按名称或六位代码检索基金。" />
        </section>
      ) : null}
      {code && loading ? <section className="data-panel"><LoadingState label="正在更新净值与技术指标" /></section> : null}
      {code && !loading && error ? <section className="data-panel"><ErrorState message={error} onRetry={() => loadAnalysis()} /></section> : null}

      {code && !loading && !error && analysis ? (
        <>
          <section className="analysis-data-strip" aria-label="数据状态">
            <span>{dataStatus.source?.label || fund.source || '数据来源未标注'}</span>
            <span>{dataStatus.basisLabel || '数据口径未标注'}</span>
            <span>数据截至 <b className="numeric">{analysis.asOf || '--'}</b></span>
            <span>抓取于 <b className="numeric">{dataStatus.fetchedAt ? new Date(dataStatus.fetchedAt).toLocaleString('zh-CN', { hour12: false }) : '--'}</b></span>
            <span>数据快照 <b className="numeric">{analysis.dataVersion || dataStatus.dataVersion || '--'}</b></span>
          </section>
          {(dataStatus.stale || dataStatus.quality?.warnings?.length) ? (
            <section className="analysis-data-warning" role="alert">
              <ShieldAlert size={16} />
              <span>{dataStatus.stale ? '数据可能滞后。' : ''}{dataStatus.quality?.warnings?.join(' ')}</span>
            </section>
          ) : null}
        </>
      ) : null}

      {code && !loading && !error && analysis ? (
        <>
          <section className="fund-header-band">
            <div className="fund-header-main">
              <div>
                <span className="fund-code numeric">{fund.code || code}</span>
                <h2>{fund.name || '基金分析'}</h2>
                <p>{fund.type || '公募基金'} · {dataStatus.basisLabel || '分析口径未标注'} · 数据截至 {fund.navDate || analysis.asOf || '--'}</p>
              </div>
              <div className="fund-header-nav">
                <span>{fund.navLabel || '最新分析值'}</span>
                <strong className="numeric">{formatNumber(fund.latestNav ?? metrics.latestNav, 4)}</strong>
                <ValueChange value={fund.dailyReturn ?? metrics.return1d} />
              </div>
            </div>
            <div className="fund-header-actions">
              <RiskBadge level={fund.riskLevel || metrics.riskLevel} />
              <IconButton label="导出当前走势数据" onClick={exportSeries}>
                <Download size={18} />
              </IconButton>
              <IconButton label={watched ? '移出自选' : '加入自选'} className={watched ? 'is-active' : ''} onClick={() => onToggleWatch(fund)}>
                <Star size={18} fill={watched ? 'currentColor' : 'none'} />
              </IconButton>
            </div>
          </section>

          <section className="analysis-metrics-strip">
            <AnalysisMetric icon={CalendarDays} label="近1月" value={metrics.return1m ?? fund.return1m} change note="区间收益" />
            <AnalysisMetric icon={TrendingUp} label="近1年" value={metrics.return1y ?? fund.return1y} change note="区间收益" />
            <AnalysisMetric icon={ShieldAlert} label="最大回撤" value={metrics.maxDrawdown ?? fund.maxDrawdown} change note="全历史观察" />
            <AnalysisMetric icon={ShieldAlert} label="当前回撤" value={metrics.currentDrawdown} change note="距近期高点" />
            <AnalysisMetric icon={Gauge} label="波动率" value={formatPercent(metrics.volatility ?? fund.volatility, 2)} note="年化估算" />
            <AnalysisMetric icon={Target} label="Sharpe" value={formatNumber(metrics.sharpe ?? fund.sharpe, 2)} note={`无风险利率 ${formatPercent((metrics.riskFreeRate || 0) * 100, 1)}`} />
          </section>

          <div className="analysis-grid">
            <section className="data-panel chart-panel">
              <div className="panel-heading">
                <div>
                  <h2>{fund.instrumentType === 'etf' ? '价格走势' : '净值走势'}</h2>
                  <p>{visibleSeries.length ? `${visibleSeries[0].date} 至 ${visibleSeries[visibleSeries.length - 1].date}` : '暂无区间'}</p>
                </div>
                <div className="chart-heading-tools">
                  <SegmentedControl label="走势区间" value={range} options={RANGE_OPTIONS} onChange={setRange} compact />
                  <div className="indicator-pills">
                    {finite(indicators.rsi ?? indicators.RSI) !== null ? <span>RSI <b className="numeric">{formatNumber(indicators.rsi ?? indicators.RSI, 1)}</b></span> : null}
                    {indicators.trend ? <span>趋势 <b>{indicators.trend}</b></span> : null}
                  </div>
                </div>
              </div>
              {visibleSeries.length ? (
                <div className="chart-frame">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={visibleSeries} margin={{ top: 14, right: 12, left: 2, bottom: 2 }}>
                      <CartesianGrid stroke="#e7e9e6" strokeDasharray="3 3" vertical={false} />
                      <XAxis dataKey="date" minTickGap={44} tick={{ fontSize: 11, fill: '#727872' }} axisLine={false} tickLine={false} />
                      <YAxis domain={['auto', 'auto']} tick={{ fontSize: 11, fill: '#727872' }} axisLine={false} tickLine={false} width={48} tickFormatter={(value) => Number(value).toFixed(2)} />
                      <Tooltip content={<ChartTooltip />} />
                      <Legend iconType="plainline" wrapperStyle={{ fontSize: 12, paddingTop: 8 }} />
                      <Line type="monotone" dataKey="nav" name={fund.instrumentType === 'etf' ? '后复权收盘价' : dataStatus.basis === 'accumulated_nav' ? '累计净值' : '单位净值'} stroke="#16805b" strokeWidth={2.2} dot={false} activeDot={{ r: 3 }} />
                      {visibleSeries.some((point) => point.ma20 !== null) ? <Line type="monotone" dataKey="ma20" name="MA20" stroke="#3478c7" strokeWidth={1.4} dot={false} connectNulls /> : null}
                      {visibleSeries.some((point) => point.ma60 !== null) ? <Line type="monotone" dataKey="ma60" name="MA60" stroke="#d58227" strokeWidth={1.4} dot={false} connectNulls /> : null}
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              ) : <EmptyState title="暂无走势数据" detail="当前基金没有可绘制的历史净值。" />}
            </section>

            <section className={`signal-panel signal-${signalTone}`}>
              <div className="panel-heading">
                <div>
                  <h2>当前研究信号</h2>
                  <p>基于最新可得净值</p>
                </div>
                <Activity size={19} />
              </div>
              <div className="signal-primary">
                <ToneBadge label={signal.label || '暂无信号'} tone={signalTone} />
                <strong>{signal.action || signal.summary || '保持观察'}</strong>
                <span>{signal.confidence ? `置信度 ${signal.confidence}` : `数据截止 ${analysis.asOf || fund.navDate || '--'}`}</span>
              </div>
              <div className="signal-reasons">
                {reasons.length ? reasons.map((reason, index) => (
                  <div key={`${reason}-${index}`}><Check size={15} /><span>{reason}</span></div>
                )) : (
                  <div><Check size={15} /><span>信号由趋势、波动和回撤约束综合生成</span></div>
                )}
                {cautions.map((caution, index) => (
                  <div className="signal-caution" key={`${caution}-${index}`}><ShieldAlert size={15} /><span>{caution}</span></div>
                ))}
              </div>
              {signal.executionNote ? <p className="signal-execution-note">{signal.executionNote}</p> : null}
              <div className="signal-levels">
                <span><small>20日均线</small><b className="numeric">{formatNumber(signal.watchLevel ?? signal.support, 4)}</b></span>
                <span><small>60日均线</small><b className="numeric">{formatNumber(signal.riskLevel ?? signal.stopLoss, 4)}</b></span>
              </div>
            </section>
          </div>

          <PlanPanel plan={analysis.plan} fund={fund} onApply={onApplyPlan ? (plan) => onApplyPlan(plan, fund) : undefined} />

          <section className="data-panel forecast-panel">
            <div className="panel-heading">
              <div>
                <h2>多周期走势预测</h2>
                <p>概率与区间均为模型估计</p>
              </div>
              <span className="model-stamp">滚动验证</span>
            </div>
            {readyForecasts.length ? (
              <div className="forecast-grid">
                {readyForecasts.map((forecast) => {
                  const probability = normalizeProbability(forecast.probabilityUp ?? forecast.upProbability);
                  const horizon = forecast.horizon || forecast.days;
                  return (
                    <article className="forecast-column" key={String(horizon)}>
                      <div className="forecast-heading">
                        <span><b className="numeric">{horizon}</b> 个交易日</span>
                        <ToneBadge label={forecast.confidence || '中等置信'} tone={probability >= 55 ? 'positive' : probability < 45 ? 'negative' : 'warning'} />
                      </div>
                      <div className="forecast-probability">
                        <span>上涨概率</span>
                        <strong className="numeric">{probability === null ? '--' : formatPercent(probability, 1)}</strong>
                        <i><b style={{ width: `${Math.max(0, Math.min(100, probability || 0))}%` }} /></i>
                      </div>
                      <div className="forecast-details">
                        <span><small>预期收益</small><ValueChange value={forecast.expectedReturn} /></span>
                        <span><small>预测区间</small><b className="numeric">{formatPercent(forecast.rangeLow, 1, true)} 至 {formatPercent(forecast.rangeHigh, 1, true)}</b></span>
                      </div>
                      <div className="forecast-evidence">
                        <span>非重叠验证 {forecast.validation?.samples ?? 0} 次</span>
                        <span>方向准确率 {formatPercent(forecast.validation?.directionalAccuracy, 1)}</span>
                        <span>Brier {formatNumber(forecast.validation?.brierScore, 3)}</span>
                        <span>有效类比样本 {formatNumber(forecast.effectiveAnalogCount, 1)}</span>
                      </div>
                      {forecast.rawProbabilityUp !== null && forecast.rawProbabilityUp !== undefined ? (
                        <small className="forecast-calibration">原始概率 {formatPercent(forecast.rawProbabilityUp, 1)}，经走查样本平滑校准</small>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            ) : <EmptyState title="暂无预测结果" detail="有效历史数据不足时不会生成预测。" />}
            {forecastPerformance ? (
              <div className="forecast-ledger" aria-label="生成后预测绩效">
                <div className="forecast-ledger-label">
                  <strong>生成后预测账本</strong>
                  <span>预测生成时固化，按后续净值自动结算</span>
                </div>
                <div className="forecast-ledger-counts">
                  <span><small>已结算</small><b className="numeric">{forecastPerformance.samples ?? 0}</b></span>
                  <span><small>待结算</small><b className="numeric">{forecastPerformance.pending ?? 0}</b></span>
                </div>
                <div className="forecast-ledger-horizons">
                  {forecastPerformance.summary?.length ? forecastPerformance.summary.map((item) => (
                    <span key={item.horizon}><b className="numeric">{item.horizon}日</b> 命中 {formatPercent(Number(item.directionalAccuracy) * 100, 1)} · Brier {formatNumber(item.brierScore, 3)} · {item.samples}次</span>
                  )) : <span>尚无到期样本，当前只登记待结算预测。</span>}
                </div>
              </div>
            ) : null}
          </section>

          <ProfessionalResearchPanel analysis={analysis} />

          <section className="data-panel analysis-evidence-panel">
            <div className="panel-heading">
              <div>
                <h2>风险与研究证据</h2>
                <p>用于判断数据完整性、尾部风险和模型适用边界</p>
              </div>
              <span className="model-stamp">{analysis.methodologyVersion || '模型版本未标注'}</span>
            </div>
            <dl className="analysis-evidence-grid">
              <div><dt>95%单日 VaR</dt><dd>{formatPercent(metrics.valueAtRisk95, 2)}</dd></div>
              <div><dt>95%尾部均值</dt><dd>{formatPercent(metrics.conditionalValueAtRisk95, 2)}</dd></div>
              <div><dt>最差单日</dt><dd>{formatPercent(metrics.worstDailyReturn, 2)}</dd></div>
              <div><dt>回撤修复</dt><dd>{metrics.risk?.maximumDrawdownRecoveryDays === null || metrics.risk?.maximumDrawdownRecoveryDays === undefined ? '尚未修复' : `${metrics.risk.maximumDrawdownRecoveryDays} 天`}</dd></div>
              <div><dt>当前水下期</dt><dd>{metrics.risk?.currentUnderwaterDays === null || metrics.risk?.currentUnderwaterDays === undefined ? '--' : `${metrics.risk.currentUnderwaterDays} 天`}</dd></div>
              <div><dt>基金经理</dt><dd>{metadata.managers?.length ? metadata.managers.join('、') : '上游未提供'}</dd></div>
              <div><dt>相对代理基准</dt><dd>{benchmark.status === 'ready' ? formatPercent(benchmark.excessReturn, 2, true) : benchmark.message || '未选择'}</dd></div>
              <div><dt>Beta / 相关性</dt><dd>{benchmark.status === 'ready' ? `${formatNumber(benchmark.beta, 2)} / ${formatNumber(benchmark.correlation, 2)}` : '--'}</dd></div>
              <div className="analysis-evidence-note"><dt>比较说明</dt><dd>{benchmark.status === 'ready' ? benchmark.disclaimer : '比较结果只在数据口径、区间与代理基准均适配时才具参考意义。'}</dd></div>
            </dl>
          </section>

          {crawlerData ? (
            <section className="data-panel analysis-evidence-panel crawler-profile-panel">
              <div className="panel-heading">
                <div><h2>爬虫扩展数据</h2><p>来自 FundCrawler 的费率、经理、规模和中长期风险收益字段</p></div>
                <span className="model-stamp">CSV 扩展源</span>
              </div>
              <dl className="analysis-evidence-grid">
                <div><dt>资产规模</dt><dd>{optionalNumber(crawlerData.size, 2, ' 亿')}</dd></div>
                <div><dt>基金管理人</dt><dd>{crawlerData.company || '--'}</dd></div>
                <div><dt>基金经理</dt><dd>{crawlerData.manager || '--'}</dd></div>
                <div><dt>经理任职</dt><dd>{optionalNumber(crawlerData.tenureYears, 1, ' 年')}</dd></div>
                <div><dt>管理 / 托管费</dt><dd>{optionalNumber(crawlerData.managementFee, 3, '%')} / {optionalNumber(crawlerData.custodyFee, 3, '%')}</dd></div>
                <div><dt>销售服务费</dt><dd>{optionalNumber(crawlerData.salesFee, 3, '%')}</dd></div>
                <div><dt>三年标准差 / 夏普</dt><dd>{optionalNumber(crawlerData.std3y, 2)} / {optionalNumber(crawlerData.sharpe3y, 2)}</dd></div>
                <div><dt>五年年化回报 / 夏普</dt><dd>{optionalNumber(crawlerData.return5y, 2, '%')} / {optionalNumber(crawlerData.sharpe5y, 2)}</dd></div>
                <div><dt>十年年化回报 / 夏普</dt><dd>{optionalNumber(crawlerData.return10y, 2, '%')} / {optionalNumber(crawlerData.sharpe10y, 2)}</dd></div>
                <div><dt>Alpha / Beta</dt><dd>{optionalNumber(crawlerData.alpha, 2)} / {optionalNumber(crawlerData.beta, 2)}</dd></div>
                <div><dt>R 平方</dt><dd>{optionalNumber(crawlerData.rSquared, 2)}</dd></div>
                <div><dt>爬虫净值快照</dt><dd>{optionalNumber(crawlerData.nav, 4)}</dd></div>
              </dl>
            </section>
          ) : null}
          <footer className="risk-note">
            研究结果使用公开日频数据与历史状态类比，未覆盖基金持仓、官方比较基准、盘中 ETF 价差或个人适当性；不构成投资建议或自动交易指令。
          </footer>
        </>
      ) : null}
    </div>
  );
}


