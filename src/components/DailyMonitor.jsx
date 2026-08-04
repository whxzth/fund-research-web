import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CalendarClock,
  Check,
  Clipboard,
  Clock3,
  ExternalLink,
  FileSearch,
  Globe2,
  Landmark,
  Radar,
  RefreshCw,
  ShieldAlert,
  WalletCards,
} from 'lucide-react';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SegmentedControl,
  ToneBadge,
  ValueChange,
  formatCurrency,
} from './Common.jsx';
import {
  fetchDailyMonitor,
  fetchMonitorPortfolioAdvice,
  formatApiError,
} from '../lib/apiAdapter.js';
import { useLocalStorage } from '../hooks/useLocalStorage.js';
import { fetchMonitorHistory, fetchMonitorHistoryReport, fetchMonitorSchedule, fetchSourceCatalog, saveMonitorSchedule } from '../lib/apiClient.js';

const RISK_OPTIONS = [
  { value: 'conservative', label: '稳健' },
  { value: 'balanced', label: '均衡' },
  { value: 'aggressive', label: '进取' },
];

const ADVICE_META = {
  reduce: { label: '止损 / 减仓', tone: 'negative' },
  add: { label: '加仓观察', tone: 'positive' },
  switch: { label: '转换优化', tone: 'info' },
  exitTiny: { label: '小额整理', tone: 'warning' },
  dca: { label: '定投调整', tone: 'neutral' },
};

const REPORT_TIME_ZONE = 'Asia/Shanghai';

function beginLatestRequest(requestRef) {
  requestRef.current.controller?.abort();
  const controller = new AbortController();
  const generation = requestRef.current.generation + 1;
  requestRef.current = { controller, generation };
  return { controller, generation };
}

function cancelLatestRequest(requestRef) {
  requestRef.current.controller?.abort();
  requestRef.current = {
    controller: null,
    generation: requestRef.current.generation + 1,
  };
}

function isLatestRequest(requestRef, request) {
  return requestRef.current.generation === request.generation && !request.controller.signal.aborted;
}

function isAbortError(error) {
  return error?.name === 'AbortError';
}

function list(value) {
  if (Array.isArray(value)) return value.filter(Boolean);
  if (value === null || value === undefined || value === '') return [];
  return [value];
}
function hasFiniteValue(value) {
  return value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
}

function displayDateTime(value) {
  if (!value) return '--';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('zh-CN', {
    timeZone: REPORT_TIME_ZONE,
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function displayDate(value) {
  if (!value) return '--';
  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return text.slice(0, 10);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: REPORT_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function confidenceTone(value) {
  const text = String(value || '').toLowerCase();
  if (text.includes('high') || text.includes('高')) return 'positive';
  if (text.includes('low') || text.includes('低')) return 'warning';
  return 'info';
}

function statusTone(value) {
  const text = String(value || '').toLowerCase();
  if (['ready', 'ok', 'complete', 'available'].some((item) => text.includes(item)) || /完成|可用/.test(text)) return 'positive';
  if (['failed', 'unavailable', 'error'].some((item) => text.includes(item)) || /失败|不可用/.test(text)) return 'negative';
  return 'warning';
}

function statusLabel(value) {
  const labels = {
    ready: '已核验',
    cached: '缓存可用',
    partial: '部分可用',
    unavailable: '不可用',
    'stale-cache': '降级缓存',
  };
  return labels[value] || value || '待核验';
}

function sessionLabel(value) {
  if (value === 'completed_daily_close') return '已完成常规盘';
  return value || '会话待核';
}

function joinText(value, fallback = '--') {
  const items = list(value);
  return items.length ? items.join('、') : fallback;
}

function sourceLabel(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  return value.name || value.id || '';
}

function sourceUrl(item) {
  return item?.url || item?.sourceUrl || item?.source?.url || '';
}

function methodologyLabel(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return joinText(value, '');
  if (typeof value !== 'object') return String(value);

  const details = [];
  if (value.completedBarsOnly) details.push('仅使用已完成日线');
  if (value.sameDateUsCloseExcludedFromSameDateAShare) details.push('不使用同日尚未可得的美股收盘数据');
  if (value.calibration) details.push(value.calibration);
  if (value.causalClaim === false) details.push('相关性不代表因果关系');
  return details.join('；');
}

function PolicyTable({ items }) {
  if (!items.length) {
    return <EmptyState title="没有已核验的新增政策" detail="可能是非交易日、来源暂时不可访问，或没有符合当前报告口径的政策原文。" />;
  }

  return (
    <>
      <div className="table-wrap desktop-table">
        <table className="data-table monitor-policy-table">
          <thead>
            <tr><th>政策与机构</th><th>发布日期</th><th>影响方向</th><th>作用周期</th><th>置信度</th><th>原文</th></tr>
          </thead>
          <tbody>
            {items.map((item, index) => (
              <tr key={item.id || item.url || `${item.title}-${index}`}>
                <td className="monitor-title-cell">
                  <strong>{item.title || '未命名政策'}</strong>
                  <span>{item.agency || item.sourceName || item.source?.name || '官方来源'}</span>
                  {item.summary ? <small>{item.summary}</small> : null}
                </td>
                <td className="numeric">{displayDate(item.publishedAt || item.published_at || item.date)}</td>
                <td>
                  <span>{joinText(item.beneficiaries || item.themes || item.sectors, '待研判')}</span>
                  {list(item.pressuredSectors || item.pressured_sectors).length ? <small className="table-subtext">承压：{joinText(item.pressuredSectors || item.pressured_sectors)}</small> : null}
                </td>
                <td>{item.timeHorizon || item.time_horizon || '待观察'}</td>
                <td>
                  <ToneBadge label={item.factConfidence || item.fact_confidence || (item.source?.name ? '官方页面' : '事实待核')} tone={confidenceTone(item.factConfidence || item.fact_confidence)} />
                  <small className="table-subtext">影响：{item.impactConfidence || item.impact_confidence || item.assessment?.confidence || '待验证'}</small>
                </td>
                <td>
                  {sourceUrl(item) ? <a className="source-link" href={sourceUrl(item)} target="_blank" rel="noreferrer" aria-label="打开政策原文" title="打开政策原文"><ExternalLink size={15} /></a> : <span className="muted">--</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="monitor-mobile-list">
        {items.map((item, index) => (
          <article className="monitor-mobile-row" key={item.id || item.url || `mobile-${item.title}-${index}`}>
            <div><strong>{item.title || '未命名政策'}</strong>{sourceUrl(item) ? <a href={sourceUrl(item)} target="_blank" rel="noreferrer" aria-label="打开政策原文"><ExternalLink size={15} /></a> : null}</div>
            <span>{item.agency || item.sourceName || item.source?.name || '官方来源'} · {displayDate(item.publishedAt || item.published_at || item.date)}</span>
            {item.summary ? <p>{item.summary}</p> : null}
            <footer><ToneBadge label={item.factConfidence || item.fact_confidence || (item.source?.name ? '官方页面' : '事实待核')} tone={confidenceTone(item.factConfidence || item.fact_confidence)} /><small>{joinText(item.beneficiaries || item.themes || item.sectors, '影响待研判')}</small></footer>
          </article>
        ))}
      </div>
    </>
  );
}

function UsLeaderTable({ items }) {
  if (!items.length) return <EmptyState title="美股行情暂不可用" detail="未使用记忆或过期报价补齐，稍后刷新即可重试。" />;
  return (
    <div className="table-wrap">
      <table className="data-table monitor-us-table">
        <thead><tr><th>标的</th><th>最新价</th><th>常规盘涨跌</th><th>会话 / 截止</th><th>A股候选链路</th></tr></thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.ticker || item.symbol || item.code}>
              <td className="fund-identity-cell"><strong>{item.name || item.ticker || item.symbol}</strong><span className="numeric">{item.ticker || item.symbol || item.code}</span></td>
              <td className="numeric">{(item.price ?? item.close) !== null && (item.price ?? item.close) !== undefined && (item.price ?? item.close) !== '' && Number.isFinite(Number(item.price ?? item.close)) ? Number(item.price ?? item.close).toFixed(2) : '--'}</td>
              <td><ValueChange value={item.changePercent ?? item.changePct ?? item.percentChange} /></td>
              <td><span>{sessionLabel(item.session || item.sessionDate)}</span><small className="table-subtext">{displayDate(item.asOf || item.timestamp)}</small></td>
              <td>{joinText(item.themes || item.aShareThemes || item.links, '待识别催化')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function OpportunityList({ items, methodology }) {
  if (!items.length) return <EmptyState title="没有达到门槛的联动窗口" detail="单一美股涨跌不会被直接转成A股买入结论。" />;
  return (
    <div className="monitor-opportunity-list">
      {items.map((item, index) => {
        const ticker = item.ticker || item.symbol || item.usSymbol || '跨市场';
        const target = item.proxyName || item.theme || item.proxyCode || joinText(item.themes || item.aShareThemes || item.targets, 'A股代理');
        const usMove = hasFiniteValue(item.opportunity?.usMove)
          ? `美股日变动 ${Number(item.opportunity.usMove) >= 0 ? '+' : ''}${(Number(item.opportunity.usMove) * 100).toFixed(2)}%`
          : '';
        const direction = item.opportunity?.direction || 'unconfirmed';
        const directionLabel = {
          'watch-up': '向上观察',
          'watch-down': '风险观察',
          neutral: '中性',
          unconfirmed: '未确认',
          unavailable: '不可用',
        }[direction] || direction;
        const directionTone = direction === 'watch-up' ? 'positive' : direction === 'watch-down' ? 'negative' : direction === 'neutral' ? 'warning' : 'info';
        const confidence = item.confidence || item.opportunity?.confidence || (item.model?.stability === 'direction-stable' ? '样本外方向稳定' : '样本外未稳定');
        return (
          <article className="monitor-opportunity" key={item.id || `${ticker}-${item.proxyCode || item.theme || index}`}>
            <header>
              <div><strong>{item.title || item.signal || `${ticker} → ${target}`}</strong><span>{ticker} · {item.window || item.observationWindow || '后续1-3个A股交易日'} · {confidence}</span></div>
              <ToneBadge label={directionLabel} tone={directionTone} />
            </header>
            <div className="monitor-linkage-flow">
              <span><small>信号</small><b>{joinText([item.catalyst || item.reason || item.opportunity?.reason, usMove], '仅有价格信号，原因待核')}</b></span>
              <span><small>A股映射</small><b>{joinText(item.themes || item.aShareThemes || item.targets || item.theme || item.proxyName, '定性映射')}</b></span>
              <span><small>传导</small><b>{item.transmission || item.mechanism || item.opportunity?.transmission || '主题映射与历史价格相关性，不能解释为因果。'}</b></span>
            </div>
            <footer>
              <span><Check size={14} />确认：{joinText(item.confirmationConditions || item.confirmation || item.confirmCondition, 'A股代理相对基准转强且成交确认')}</span>
              <span><ShieldAlert size={14} />失效：{joinText(item.invalidationConditions || item.invalidation || item.invalidateCondition, '美股信号反转或A股代理跌破观察位')}</span>
            </footer>
          </article>
        );
      })}
      {methodologyLabel(methodology) ? <p className="monitor-methodology">{methodologyLabel(methodology)}</p> : null}
    </div>
  );
}
function StrategyPanel({ strategy }) {
  const confirmConditions = list(strategy?.conditions?.confirm || strategy?.conditions);
  const invalidateConditions = list(strategy?.conditions?.invalidate);
  return (
    <div className="monitor-strategy-grid">
      <div><span>风险基调</span><strong>{strategy?.riskTone || '等待数据确认'}</strong><p>{strategy?.positionGuidance || '关键来源不足时保持原仓位，不新增方向性暴露。'}</p></div>
      <div><span>优先观察</span><strong>{joinText(strategy?.focus, '暂无高置信度方向')}</strong><p>{joinText(confirmConditions, '只有政策、行情和A股强度相互确认后才分批执行。')}</p></div>
      <div><span>暂时回避</span><strong>{joinText(strategy?.avoid, '无额外回避项')}</strong><p>{joinText(invalidateConditions, '任一核心信号失效时停止新增仓位并复核。')}</p></div>
    </div>
  );
}
function formatWeight(value) {
  if (!hasFiniteValue(value)) return null;
  const number = Number(value);
  return `${(number * 100).toFixed(1)}%`;
}

function adviceIdentity(item) {
  return {
    code: item.code || item.fundCode || item.fund?.code || '--',
    name: item.name || item.fundName || item.fund?.name || item.code || '未命名基金',
  };
}

function AdviceList({ items, category }) {
  if (!items.length) return <EmptyState title="无符合条件项目" detail="当前持仓没有达到这一类建议的触发门槛。" />;
  return (
    <div className="monitor-advice-list">
      {items.map((item, index) => {
        const fund = adviceIdentity(item);
        const position = item.position || {};
        const marketValue = item.marketValue ?? item.currentValue ?? position.marketValue;
        const allocation = formatWeight(position.allocation);
        const targetWeight = formatWeight(position.targetWeight);
        const maximumWeight = formatWeight(position.maxWeight);
        const switchCandidate = item.switchCandidate;
        const target = item.targetRange || item.targetWeightRange || item.target
          || (switchCandidate ? `比较：${switchCandidate.name || switchCandidate.code}` : null)
          || joinText([targetWeight ? `目标 ${targetWeight}` : null, maximumWeight ? `上限 ${maximumWeight}` : null], '观察，不立即调整');
        const trigger = item.trigger || item.triggerCondition || joinText(item.reasons, item.reason || '等待信号确认');
        const invalidation = item.invalidation || item.invalidateCondition || joinText(item.cautions, '数据过期或趋势反转时重新评估');
        const feeNote = item.feeCheck || item.subscriptionCheck || (hasFiniteValue(item.fees?.totalFee)
          ? `已知综合年费率 ${Number(item.fees.totalFee).toFixed(3)}%`
          : '申赎状态与持有期费用需在官方渠道核验');
        const rationale = item.reason || item.rationale || joinText(item.reasons, '基于基金趋势、风险约束与当日市场背景综合判断。');
        return (
          <article className="monitor-advice-row" key={item.id || `${fund.code}-${index}`}>
            <header><div><strong>{fund.name}</strong><span className="numeric">{fund.code}{hasFiniteValue(marketValue) ? ` · ${formatCurrency(marketValue, true)}` : ''}{allocation ? ` · 仓位 ${allocation}` : ''}</span></div><ToneBadge label={item.actionLabel || item.label || item.operation || item.action || ADVICE_META[category].label} tone={item.tone || ADVICE_META[category].tone} /></header>
            <div>
              <span><small>目标 / 分批</small><b>{target}{item.batchSize || item.batch ? ` · ${item.batchSize || item.batch}` : ' · 按计划分批'}</b></span>
              <span><small>触发条件</small><b>{trigger}</b></span>
              <span><small>失效条件</small><b>{invalidation}</b></span>
            </div>
            <footer><span>{rationale}</span><small>{feeNote} · {item.confidence || (item.status === 'ready' ? '条件式建议' : '低置信度')}</small></footer>
          </article>
        );
      })}
    </div>
  );
}
function SourceList({ sources, failures }) {
  return (
    <div className="monitor-source-grid">
      <div>
        <h3>已覆盖来源</h3>
        {sources.length ? sources.map((source) => (
          <a key={source.id || source.url} href={source.url} target="_blank" rel="noreferrer">
            <span><strong>{source.name || source.id}</strong><small>{displayDate(source.publishedAt || source.retrievedAt)}</small></span><ExternalLink size={14} />
          </a>
        )) : <span className="monitor-source-empty">暂无可核验来源</span>}
      </div>
      <div>
        <h3>数据缺口</h3>
        {failures.length ? failures.map((failure, index) => (
          <p key={`${failure.scope}-${failure.source}-${index}`}><AlertTriangle size={14} /><span><strong>{sourceLabel(failure.source) || failure.scope || '数据源'}</strong><small>{failure.message || '暂时不可访问'}</small></span></p>
        )) : <p><Check size={14} /><span><strong>未发现阻断项</strong><small>仍需关注行情和基金净值发布时间差异</small></span></p>}
      </div>
    </div>
  );
}

function sourceStatusLabel(status) {
  return ({
    available: '可用',
    unknown: '待验证',
    stale: '数据过期',
    degraded: '上游异常',
    invalid: '格式无效',
    ready_without_result: '等待结果',
    not_configured: '未配置',
    manual_required: '需人工核验',
  })[status] || '待验证';
}

function sourceStatusTone(status) {
  if (status === 'available') return 'positive';
  if (status === 'unknown' || status === 'ready_without_result' || status === 'manual_required') return 'warning';
  return 'negative';
}

function SourceCatalog({ catalog }) {
  const items = Array.isArray(catalog?.sources) ? catalog.sources : [];
  if (!items.length) return null;
  return (
    <div className="saved-plan-list source-catalog-list">
      {items.map((source) => (
        <article className="saved-plan-row" key={source.id}>
          <div>
            <strong>{source.label}</strong>
            <small>{(source.roles || []).join(' · ')}</small>
          </div>
          <div>
            <ToneBadge label={sourceStatusLabel(source.status)} tone={sourceStatusTone(source.status)} />
            <small>{source.limitation}</small>
            {source.health?.lastSuccessAt ? <small>最近成功：{displayDate(source.health.lastSuccessAt)}</small> : null}
            {source.health?.ageDays != null ? <small>数据年龄：{source.health.ageDays} 天</small> : null}
          </div>
        </article>
      ))}
    </div>
  );
}

function scheduleStatusLabel(status) {
  return ({
    ready: '最近执行完整',
    partial: '最近部分可用',
    unavailable: '最近来源不可用',
    running: '正在执行',
    error: '最近执行失败',
    never: '等待首次执行',
  })[status] || '等待首次执行';
}

function scheduleStatusTone(status) {
  if (status === 'ready') return 'positive';
  if (!status || status === 'partial' || status === 'running' || status === 'never') return 'warning';
  return 'negative';
}

function scheduleRunDetail(schedule) {
  if (!schedule) return '正在读取调度状态';
  const attempts = Number(schedule.attemptCount) || 0;
  const attemptLabel = attempts ? `${schedule.attemptDate || '当日'}已尝试 ${attempts} 次` : '';
  if (schedule.lastStatus === 'running') {
    return `${attemptLabel || '自动任务正在执行'}${schedule.leaseExpiresAt ? ` · 租约至 ${displayDateTime(schedule.leaseExpiresAt)}` : ''}`;
  }
  if (schedule.nextAttemptAt) {
    return `${attemptLabel || '本次执行未完成'} · 下次 ${displayDateTime(schedule.nextAttemptAt)}`;
  }
  if (schedule.lastCompletedAt) return `最近 ${displayDateTime(schedule.lastCompletedAt)}`;
  return '尚未自动执行';
}

function scheduleIssueText(schedule, requestError) {
  if (requestError) return requestError;
  if (!schedule?.lastError) return '';
  if (schedule.nextAttemptAt) {
    if (schedule.lastStatus === 'partial') return '本次仅获取到部分数据，已安排自动重试';
    if (schedule.lastStatus === 'unavailable') return '数据来源暂时不可用，已安排自动重试';
    return '本次自动监控执行失败，已安排自动重试';
  }
  if (schedule.attemptCount && schedule.lastRunDate === schedule.attemptDate && schedule.lastStatus !== 'ready') {
    return `当日已完成 ${schedule.attemptCount} 次尝试，自动重试已停止`;
  }
  return schedule.lastError;
}

export default function DailyMonitor({ holdings = [] }) {
  const [portfolioSettings] = useLocalStorage('nav-research-portfolio-settings-v1', { cash: 0, reserve: 20, maxWeight: 30, lossTolerance: 15 });
  const [report, setReport] = useState(null);
  const [advice, setAdvice] = useState(null);
  const [riskProfile, setRiskProfile] = useState('balanced');
  const [activeAdvice, setActiveAdvice] = useState('reduce');
  const [loading, setLoading] = useState(true);
  const [adviceLoading, setAdviceLoading] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [sourceCatalog, setSourceCatalog] = useState(null);
  const [monitorSchedule, setMonitorSchedule] = useState(null);
  const [scheduleSaving, setScheduleSaving] = useState(false);
  const [scheduleError, setScheduleError] = useState('');
  const [historyReports, setHistoryReports] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [viewingHistoryDate, setViewingHistoryDate] = useState('');
  const reportRequestRef = useRef({ controller: null, generation: 0 });
  const adviceRequestRef = useRef({ controller: null, generation: 0 });

  const normalizedHoldings = useMemo(() => (Array.isArray(holdings) ? holdings : []).map((holding) => ({
    code: String(holding.code || ''),
    name: holding.name || holding.code,
    type: holding.type || '',
    shares: Number(holding.shares),
    cost: Number(holding.cost),
    latestNav: Number(holding.latestNav),
    navDate: holding.navDate || null,
    targetWeight: holding.targetWeight ?? null,
  })).filter((holding) => /^\d{6}$/.test(holding.code)), [holdings]);

  async function loadAdvice(nextReport = report, nextRisk = riskProfile) {
    const request = beginLatestRequest(adviceRequestRef);
    if (!normalizedHoldings.length) {
      setAdvice(null);
      setAdviceLoading(false);
      return;
    }
    setAdviceLoading(true);
    try {
      const nextAdvice = await fetchMonitorPortfolioAdvice({
        holdings: normalizedHoldings,
        riskProfile: nextRisk,
        cash: hasFiniteValue(portfolioSettings?.cash) ? Number(portfolioSettings.cash) : null,
        marketContext: nextReport,
        signal: request.controller.signal,
      });
      if (!isLatestRequest(adviceRequestRef, request)) return;
      setAdvice(nextAdvice);
    } catch (requestError) {
      if (!isLatestRequest(adviceRequestRef, request) || isAbortError(requestError)) return;
      setAdvice({
        categories: {},
        failures: [{ scope: 'portfolio', message: formatApiError(requestError) }],
        overall: '持仓分析暂时不可用，日报其余部分仍可使用。',
      });
    } finally {
      if (isLatestRequest(adviceRequestRef, request)) setAdviceLoading(false);
    }
  }

  async function load(forceRefresh = false) {
    const request = beginLatestRequest(reportRequestRef);
    cancelLatestRequest(adviceRequestRef);
    setHistoryLoading(false);
    setAdviceLoading(false);
    setLoading(true);
    setError('');
    try {
      const [nextReport, nextCatalog] = await Promise.all([
        fetchDailyMonitor({ refresh: forceRefresh, signal: request.controller.signal }),
        fetchSourceCatalog({ signal: request.controller.signal }).catch(() => null),
      ]);
      const [nextSchedule, nextHistory] = await Promise.all([
        fetchMonitorSchedule({ signal: request.controller.signal }).catch(() => null),
        fetchMonitorHistory({ limit: 14, signal: request.controller.signal }).catch(() => null),
      ]);
      if (!isLatestRequest(reportRequestRef, request)) return;
      setAdvice(null);
      setReport(nextReport);
      setViewingHistoryDate('');
      setSourceCatalog(nextCatalog);
      if (nextSchedule) setMonitorSchedule(nextSchedule);
      if (nextHistory?.reports) setHistoryReports(nextHistory.reports);
      await loadAdvice(nextReport, riskProfile);
    } catch (requestError) {
      if (!isLatestRequest(reportRequestRef, request) || isAbortError(requestError)) return;
      setError(formatApiError(requestError));
    } finally {
      if (isLatestRequest(reportRequestRef, request)) setLoading(false);
    }
  }
  async function updateSchedule(patch) {
    if (!monitorSchedule || scheduleSaving) return;
    const previous = monitorSchedule;
    const next = { ...previous, ...patch };
    setMonitorSchedule(next);
    setScheduleSaving(true);
    setScheduleError('');
    try {
      const saved = await saveMonitorSchedule({ enabled: next.enabled, runTime: next.runTime, weekdaysOnly: next.weekdaysOnly });
      setMonitorSchedule(saved);
    } catch (requestError) {
      setMonitorSchedule(previous);
      setScheduleError(formatApiError(requestError));
    } finally {
      setScheduleSaving(false);
    }
  }

  async function viewHistory(date) {
    if (!date || loading || historyLoading || adviceLoading) return;
    const request = beginLatestRequest(reportRequestRef);
    cancelLatestRequest(adviceRequestRef);
    setLoading(false);
    setAdviceLoading(false);
    setHistoryLoading(true);
    setScheduleError('');
    try {
      const historicalReport = await fetchMonitorHistoryReport(date, { signal: request.controller.signal });
      if (!isLatestRequest(reportRequestRef, request)) return;
      setAdvice(null);
      setReport(historicalReport);
      setViewingHistoryDate(date);
    } catch (requestError) {
      if (!isLatestRequest(reportRequestRef, request) || isAbortError(requestError)) return;
      setScheduleError(formatApiError(requestError));
    } finally {
      if (isLatestRequest(reportRequestRef, request)) setHistoryLoading(false);
    }
  }

  useEffect(() => {
    load(false);
    // The report is loaded once on entry; refresh and risk changes remain explicit user actions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => {
      cancelLatestRequest(reportRequestRef);
      cancelLatestRequest(adviceRequestRef);
    };
  }, []);

  async function changeRisk(value) {
    if (viewingHistoryDate || loading || historyLoading || adviceLoading) return;
    setRiskProfile(value);
    await loadAdvice(report, value);
  }
  async function copyMarkdown() {
    if (!report?.markdown) return;
    try {
      await navigator.clipboard.writeText(report.markdown);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  if (loading && !report) return <LoadingState label="正在核验政策与跨市场行情" />;
  if (error && !report) return <ErrorState message={error} onRetry={() => load(true)} />;

  const policies = list(report?.policies?.items);
  const usLeaders = list(report?.usLeaders?.items);
  const availableUsLeaders = usLeaders.filter((item) => item.status !== 'unavailable');
  const opportunities = list(report?.lagOpportunities?.items).filter((item) => item.status === 'ready' || !item.status);
  const activeOpportunityCount = opportunities.filter((item) => ['watch-up', 'watch-down'].includes(item.opportunity?.direction)).length;
  const sources = list(report?.sources);
  const failures = list(report?.partialFailures);
  const categories = advice?.categories || {};
  const currentAdvice = list(categories[activeAdvice]);
  const reportTone = statusTone(report?.status);
  const overallText = typeof advice?.overall === 'string'
    ? advice.overall
    : advice?.overall?.guidance || (typeof advice?.summary === 'string' ? advice.summary : null)
      || '保持组合约束，等待高置信度信号确认后再分批调整。';
  const reportBusy = loading || historyLoading || adviceLoading;
  const scheduleIssue = scheduleIssueText(monitorSchedule, scheduleError);

  return (
    <div className="view-stack monitor-view" aria-busy={reportBusy || undefined}>
      <section className="monitor-toolbar">
        <div className="monitor-run-state">
          <span className="monitor-radar"><Radar size={19} /></span>
          <div><strong>{viewingHistoryDate ? '历史监控' : '今日监控'}</strong><span>{displayDateTime(report?.generatedAt)} · Asia/Shanghai</span></div>
          <ToneBadge label={report?.status === 'ready' ? '数据完整' : report?.status === 'unavailable' ? '来源不可用' : '部分可用'} tone={reportTone} />
        </div>
        <div className="monitor-actions">
          <button className="button button-secondary" type="button" onClick={copyMarkdown} disabled={!report?.markdown}><Clipboard size={15} />{copied ? '已复制' : '复制日报'}</button>
          <button className="button button-primary" type="button" onClick={() => load(true)} disabled={reportBusy}><RefreshCw className={loading ? 'spin' : ''} size={15} />开始监控</button>
        </div>
      </section>

      <section className="monitor-schedule-bar" aria-label="自动监控设置">
        <div className="monitor-schedule-title">
          <CalendarClock size={17} />
          <div><strong>自动监控</strong><span>本地服务运行期间 · Asia/Shanghai</span></div>
        </div>
        <div className="monitor-schedule-controls">
          <label className="monitor-check-control"><input type="checkbox" checked={Boolean(monitorSchedule?.enabled)} disabled={!monitorSchedule || scheduleSaving} onChange={(event) => updateSchedule({ enabled: event.target.checked })} /><span>启用</span></label>
          <label className="monitor-check-control"><input type="checkbox" checked={Boolean(monitorSchedule?.weekdaysOnly)} disabled={!monitorSchedule || scheduleSaving} onChange={(event) => updateSchedule({ weekdaysOnly: event.target.checked })} /><span>仅周一至周五</span></label>
          <label className="monitor-time-control"><span>执行时间</span><input type="time" value={monitorSchedule?.runTime || '08:30'} disabled={!monitorSchedule || scheduleSaving || !monitorSchedule.enabled} onChange={(event) => updateSchedule({ runTime: event.target.value })} /></label>
          <select aria-label="历史日报" value={viewingHistoryDate} disabled={reportBusy || !historyReports.length} onChange={(event) => event.target.value ? viewHistory(event.target.value) : load(false)}>
            <option value="">{historyLoading ? '正在读取历史' : viewingHistoryDate ? '返回今日日报' : '历史日报'}</option>
            {historyReports.map((item) => <option key={item.reportDate} value={item.reportDate}>{item.reportDate} · {item.status === 'ready' ? '完整' : item.status === 'partial' ? '部分可用' : '来源不可用'}</option>)}
          </select>
        </div>
        <div className="monitor-schedule-status">
          <ToneBadge label={scheduleStatusLabel(monitorSchedule?.lastStatus)} tone={scheduleStatusTone(monitorSchedule?.lastStatus)} />
          <small>{scheduleRunDetail(monitorSchedule)}</small>
          {scheduleIssue ? <span role="alert">{scheduleIssue}</span> : null}
        </div>
      </section>
      {error && report ? <div className="monitor-inline-error" role="alert"><AlertTriangle size={15} /><span>刷新失败，继续显示当前报告：{error}</span></div> : null}
      <section className="summary-strip monitor-summary">
        <div className="summary-stat summary-info"><span className="summary-icon"><Landmark size={17} /></span><div><span>政策原文</span><strong className="numeric">{policies.length}</strong><small>{statusLabel(report?.policies?.status)}</small></div></div>
        <div className="summary-stat"><span className="summary-icon"><Globe2 size={17} /></span><div><span>美股龙头</span><strong className="numeric">{availableUsLeaders.length}/5</strong><small>{usLeaders[0]?.asOf ? `截至 ${usLeaders[0].asOf}` : '常规盘会话待定'}</small></div></div>
        <div className="summary-stat summary-warning"><span className="summary-icon"><BarChart3 size={17} /></span><div><span>联动窗口</span><strong className="numeric">{activeOpportunityCount}</strong><small>定性或历史检验信号</small></div></div>
        <div className="summary-stat summary-positive"><span className="summary-icon"><WalletCards size={17} /></span><div><span>基金持仓</span><strong className="numeric">{normalizedHoldings.length}</strong><small>{viewingHistoryDate ? '历史报告不复算建议' : normalizedHoldings.length ? '已纳入今日复核' : '暂无模拟持仓'}</small></div></div>
      </section>

      <section className="data-panel monitor-policy-panel">
        <div className="panel-heading"><div><h2>利好政策汇总（{report?.reportDate || displayDate(report?.generatedAt)}）</h2><p>只展示已取得来源和发布日期的事件，事实与影响置信度分开评估</p></div><ToneBadge label={statusLabel(report?.policies?.status)} tone={statusTone(report?.policies?.status)} /></div>
        {report?.policies?.note ? <p className="monitor-section-note">{report.policies.note}</p> : null}
        <PolicyTable items={policies} />
      </section>

      <section className="data-panel">
        <div className="panel-heading"><div><h2>美股夜盘异动</h2><p>常规盘、盘前和盘后不会混用</p></div><Clock3 size={18} /></div>
        <UsLeaderTable items={usLeaders} />
        {report?.usLeaders?.note ? <p className="monitor-section-note">{report.usLeaders.note}</p> : null}
      </section>

      <section className="data-panel">
        <div className="panel-heading"><div><h2>A股慢半拍机会分析</h2><p>联动是待验证假设，不等同于必然跟涨</p></div><FileSearch size={18} /></div>
        <OpportunityList items={opportunities} methodology={report?.lagOpportunities?.methodology} />
      </section>

      <section className="data-panel monitor-strategy-panel">
        <div className="panel-heading"><div><h2>核心策略</h2><p>仓位边界、确认条件和失效条件同时生效</p></div><ShieldAlert size={18} /></div>
        <StrategyPanel strategy={report?.coreStrategy} />
      </section>

      <section className="data-panel monitor-portfolio-panel">
        <div className="panel-heading monitor-advice-heading">
          <div><h2>{viewingHistoryDate ? '历史报告与持仓建议' : '今日基金操作建议'}</h2><p>{viewingHistoryDate ? `正在查看 ${viewingHistoryDate} 的归档报告` : normalizedHoldings.length ? `基于 ${normalizedHoldings.length} 项模拟持仓，未覆盖基金底层实时持股` : '添加模拟持仓后可生成批量复核建议'}</p></div>
          {!viewingHistoryDate ? <SegmentedControl label="风险偏好" value={riskProfile} options={RISK_OPTIONS} onChange={changeRisk} compact disabled={reportBusy} /> : null}
        </div>
        {viewingHistoryDate ? (
          <div className="monitor-history-advice-note" role="note"><Clock3 size={17} /><div><strong>历史报告不重算当前持仓建议</strong><span>当前持仓、净值和风险参数可能已变化；返回今日日报后恢复实时建议。</span></div></div>
        ) : !normalizedHoldings.length ? <EmptyState title="暂无可分析持仓" detail="先在“模拟持仓”中添加基金、份额和成本，日报会自动读取。" /> : adviceLoading ? <LoadingState label="正在逐只复核持仓" /> : (
          <>
            <div className="monitor-advice-tabs" role="tablist" aria-label="建议分类">
              {Object.entries(ADVICE_META).map(([key, meta]) => <button type="button" role="tab" aria-selected={activeAdvice === key} className={activeAdvice === key ? 'active' : ''} key={key} onClick={() => setActiveAdvice(key)}><span>{meta.label}</span><b className="numeric">{list(categories[key]).length}</b></button>)}
            </div>
            <AdviceList items={currentAdvice} category={activeAdvice} />
            <div className="monitor-overall"><strong>总仓位建议</strong><p>{overallText}</p></div>
          </>
        )}
      </section>

      <section className="data-panel monitor-sources-panel">
        <div className="panel-heading"><div><h2>数据覆盖与缺口</h2><p>来源失败不会由记忆或虚构数据补齐</p></div><Globe2 size={18} /></div>
        <SourceList sources={sources} failures={[...failures, ...list(advice?.failures)]} />
        <SourceCatalog catalog={sourceCatalog} />
      </section>

      <footer className="risk-note">{report?.disclaimer || '报告仅供研究和决策支持，不承诺收益，不替代持牌机构的适当性评估与个性化投资建议。'}</footer>
    </div>
  );
}
