import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BarChart3,
  ChevronRight,
  Eye,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Target,
} from 'lucide-react';
import { fetchScreener, formatApiError } from '../lib/apiAdapter.js';
import { finiteNumber } from '../lib/numeric.js';
import {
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

const HORIZON_OPTIONS = [
  { value: 5, label: '5日' },
  { value: 20, label: '20日' },
  { value: 60, label: '60日' },
];

const COLUMNS = [
  { key: 'name', label: '基金', align: 'left' },
  { key: 'score', label: '研究评分' },
  { key: 'return1m', label: '近1月' },
  { key: 'return1y', label: '近1年' },
  { key: 'maxDrawdown', label: '最大回撤' },
  { key: 'probabilityUp', label: '上涨概率' },
  { key: 'signal', label: '当前信号' },
  { key: 'planAction', label: '计划动作' },
];

function finite(value, fallback = null) {
  return finiteNumber(value) ?? fallback;
}

function asFailureCount(failures) {
  if (Array.isArray(failures)) return failures.length;
  return finite(failures, 0);
}

function normalizeProbability(value) {
  return finite(value);
}

function Stat({ icon: Icon, label, value, detail, tone = 'default' }) {
  return (
    <div className={`summary-stat summary-${tone}`}>
      <span className="summary-icon"><Icon size={17} /></span>
      <div>
        <span>{label}</span>
        <strong className="numeric">{value}</strong>
        <small>{detail}</small>
      </div>
    </div>
  );
}

function SortButton({ column, sort, onSort }) {
  const active = sort.key === column.key;
  const Icon = active ? (sort.direction === 'asc' ? ArrowUp : ArrowDown) : ArrowUpDown;
  return (
    <button className={`sort-button ${active ? 'active' : ''}`} type="button" onClick={() => onSort(column.key)}>
      {column.label}
      <Icon size={13} />
    </button>
  );
}

export default function MarketScreener({ watchlist, onToggleWatch, onAnalyze }) {
  const [risk, setRisk] = useState('balanced');
  const [horizon, setHorizon] = useState(20);
  const [query, setQuery] = useState('');
  const [payload, setPayload] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [sort, setSort] = useState({ key: 'score', direction: 'desc' });
  const [requestedCodes, setRequestedCodes] = useState([]);
  const [inputMessage, setInputMessage] = useState('');

  const load = useCallback((signal) => {
    setLoading(true);
    setError('');
    fetchScreener({ risk, horizon, codes: requestedCodes, signal })
      .then((data) => setPayload(data || { items: [] }))
      .catch((requestError) => {
        const message = formatApiError(requestError);
        if (message) setError(message);
      })
      .finally(() => {
        if (!signal?.aborted) setLoading(false);
      });
  }, [horizon, requestedCodes, risk]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const watchedCodes = useMemo(() => new Set((watchlist || []).map((item) => String(item.code))), [watchlist]);
  const items = useMemo(() => {
    const raw = Array.isArray(payload?.items) ? payload.items : [];
    const keyword = query.trim().toLowerCase();
    const filtered = requestedCodes.length
      ? raw
      : keyword
        ? raw.filter((item) => `${item.code} ${item.name} ${item.type}`.toLowerCase().includes(keyword))
        : raw;

    return [...filtered].sort((a, b) => {
      const key = sort.key;
      let left;
      let right;
      if (key === 'probabilityUp') {
        left = normalizeProbability(a.forecast?.probabilityUp);
        right = normalizeProbability(b.forecast?.probabilityUp);
      } else if (key === 'signal') {
        left = a.signal?.label || '';
        right = b.signal?.label || '';
      } else if (key === 'planAction') {
        left = a.plan?.actionLabel || '';
        right = b.plan?.actionLabel || '';
      } else {
        left = a[key];
        right = b[key];
      }
      const leftNumber = finite(left);
      const rightNumber = finite(right);
      const comparison = leftNumber !== null && rightNumber !== null
        ? leftNumber - rightNumber
        : String(left ?? '').localeCompare(String(right ?? ''), 'zh-CN');
      return sort.direction === 'asc' ? comparison : -comparison;
    });
  }, [payload, query, requestedCodes, sort]);

  const stats = useMemo(() => {
    const raw = Array.isArray(payload?.items) ? payload.items : [];
    if (!raw.length) return { count: 0, positive: 0, median: '--', drawdown: '--' };
    const probabilities = raw.map((item) => normalizeProbability(item.forecast?.probabilityUp)).filter(Number.isFinite);
    const scores = raw.map((item) => finite(item.score)).filter(Number.isFinite).sort((a, b) => a - b);
    const drawdowns = raw.map((item) => finite(item.maxDrawdown)).filter(Number.isFinite);
    const middle = Math.floor(scores.length / 2);
    const median = scores.length
      ? (scores.length % 2 ? scores[middle] : (scores[middle - 1] + scores[middle]) / 2)
      : null;
    return {
      count: raw.length,
      positive: probabilities.filter((value) => value >= 55).length,
      median: median === null ? '--' : formatNumber(median, 1),
      drawdown: drawdowns.length ? formatPercent(Math.min(...drawdowns), 1) : '--',
    };
  }, [payload]);

  function handleSort(key) {
    setSort((current) => current.key === key
      ? { key, direction: current.direction === 'desc' ? 'asc' : 'desc' }
      : { key, direction: key === 'name' ? 'asc' : 'desc' });
  }

  function parseCodeInput(value) {
    const tokens = value.split(/[,，;；\s]+/).map((item) => item.trim()).filter(Boolean);
    const codes = [];
    const invalid = [];
    tokens.forEach((token) => {
      if (/^\d{6}$/.test(token)) codes.push(token);
      else invalid.push(token);
    });
    return { codes: [...new Set(codes)], invalid };
  }

  function identifyCodes(event) {
    event.preventDefault();
    const { codes, invalid } = parseCodeInput(query);
    if (!codes.length) {
      setRequestedCodes([]);
      setInputMessage(query.trim() ? '未识别到六位基金代码，已保留名称搜索。' : '');
      return;
    }
    if (codes.length > 50) {
      setInputMessage('一次最多识别 50 只基金，请分批处理。');
      return;
    }
    setRequestedCodes(codes);
    setInputMessage(invalid.length
      ? `已识别 ${codes.length} 只基金；已忽略 ${invalid.length} 项非代码内容。`
      : `已识别 ${codes.length} 只基金。`);
  }

  function clearSearch() {
    setQuery('');
    setRequestedCodes([]);
    setInputMessage('');
  }

  const asOf = payload?.asOf || payload?.filters?.asOf;
  const failures = Array.isArray(payload?.failures) ? payload.failures : [];

  return (
    <div className="view-stack">
      <section className="view-toolbar" aria-label="筛选条件">
        <form className="toolbar-group toolbar-search" onSubmit={identifyCodes}>
          <label className="field-label" htmlFor="market-search">搜索</label>
          <div className="search-field">
            <Search size={16} />
            <input
              id="market-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="基金名称，或粘贴逗号分隔的六位代码"
            />
            {query ? <button type="button" onClick={clearSearch} aria-label="清空搜索">清除</button> : null}
            <button type="submit" aria-label="识别基金代码" title="识别基金代码"><Search size={15} /></button>
          </div>
          {inputMessage ? <span className="batch-input-message" role="status">{inputMessage}</span> : null}
        </form>
        <div className="toolbar-group">
          <span className="field-label">风险偏好</span>
          <SegmentedControl label="风险偏好" value={risk} options={RISK_OPTIONS} onChange={setRisk} />
        </div>
        <div className="toolbar-group">
          <span className="field-label">预测周期</span>
          <SegmentedControl label="预测周期" value={horizon} options={HORIZON_OPTIONS} onChange={setHorizon} />
        </div>
        <div className="toolbar-meta">
          <span>数据截止</span>
          <strong className="numeric">{asOf || '--'}</strong>
        </div>
      </section>

      <section className="summary-strip" aria-label="市场摘要">
        <Stat icon={BarChart3} label="可比基金" value={stats.count} detail="当前基金池" />
        <Stat icon={Sparkles} label="积极预期" value={stats.positive} detail="上涨概率 ≥ 55%" tone="positive" />
        <Stat icon={Target} label="评分中位数" value={stats.median} detail="风险收益综合" tone="info" />
        <Stat icon={ShieldCheck} label="区间最大回撤" value={stats.drawdown} detail={`异常数据 ${asFailureCount(payload?.failures)} 项`} tone="warning" />
      </section>

      {requestedCodes.length && failures.length ? (
        <section className="batch-failures" aria-live="polite">
          <strong>未完成识别</strong>
          <span>{failures.map((item) => item.code).filter(Boolean).join('、')}</span>
        </section>
      ) : null}

      <section className="data-panel screener-panel">
        <div className="panel-heading">
          <div>
            <h2>基金研究池</h2>
            <p>{query ? `匹配 ${items.length} 只基金` : '按综合评分排序，信号基于收盘净值'}</p>
          </div>
          <span className="data-status"><i />净值已对齐</span>
        </div>

        {loading ? <LoadingState label="正在计算基金评分" /> : null}
        {!loading && error ? <ErrorState message={error} onRetry={() => load()} /> : null}
        {!loading && !error && items.length === 0 ? (
          <EmptyState
            title={query ? '没有匹配的基金' : '基金池暂无可用数据'}
            detail={query ? '请尝试基金代码或更短的关键词。' : '请稍后重新同步数据。'}
          />
        ) : null}

        {!loading && !error && items.length > 0 ? (
          <>
            <div className="table-wrap desktop-table">
              <table className="data-table fund-table">
                <thead>
                  <tr>
                    {COLUMNS.map((column) => (
                      <th key={column.key} className={column.align === 'left' ? 'align-left' : ''}>
                        <SortButton column={column} sort={sort} onSort={handleSort} />
                      </th>
                    ))}
                    <th><span className="sr-only">操作</span></th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => {
                    const probability = normalizeProbability(item.forecast?.probabilityUp);
                    const watched = watchedCodes.has(String(item.code));
                    const tone = normalizeTone(item.signal?.tone, item.signal?.label);
                    return (
                      <tr key={item.code} onDoubleClick={() => onAnalyze(item)}>
                        <td className="fund-identity-cell">
                          <button type="button" className="fund-name-button" onClick={() => onAnalyze(item)}>
                            <strong>{item.name || '未命名基金'}</strong>
                            <span><b className="numeric">{item.code}</b>{item.type ? ` · ${item.type}` : ''}</span>
                          </button>
                        </td>
                        <td>
                          <div className="score-cell">
                            <strong className="numeric">{formatNumber(item.score, 1)}</strong>
                            <span><i style={{ width: `${Math.max(0, Math.min(100, finite(item.score, 0)))}%` }} /></span>
                          </div>
                        </td>
                        <td><ValueChange value={item.return1m} /></td>
                        <td><ValueChange value={item.return1y} /></td>
                        <td><ValueChange value={item.maxDrawdown} /></td>
                        <td>
                          <div className="probability-cell">
                            <strong className="numeric">{probability === null ? '--' : formatPercent(probability, 1)}</strong>
                            <span>{item.forecast?.confidence || '中等置信'}</span>
                          </div>
                        </td>
                        <td><ToneBadge label={item.signal?.label} tone={tone} /></td>
                        <td><div className="screener-plan-cell"><strong>{item.plan?.actionLabel || '--'}</strong><small>{item.plan?.targetWeight === null || item.plan?.targetWeight === undefined ? '--' : `目标 ${(Number(item.plan.targetWeight) * 100).toFixed(1)}%`}</small></div></td>
                        <td>
                          <div className="row-actions">
                            <IconButton label={watched ? '移出自选' : '加入自选'} className={watched ? 'is-active' : ''} onClick={() => onToggleWatch(item)}>
                              <Star size={16} fill={watched ? 'currentColor' : 'none'} />
                            </IconButton>
                            <IconButton label="查看基金分析" onClick={() => onAnalyze(item)}>
                              <ChevronRight size={17} />
                            </IconButton>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="mobile-fund-list">
              {items.map((item) => {
                const watched = watchedCodes.has(String(item.code));
                const probability = normalizeProbability(item.forecast?.probabilityUp);
                return (
                  <article className="mobile-fund-row" key={item.code}>
                    <div className="mobile-fund-heading">
                      <button type="button" onClick={() => onAnalyze(item)}>
                        <strong>{item.name}</strong>
                        <span className="numeric">{item.code} · {item.type || '基金'}</span>
                      </button>
                      <IconButton label={watched ? '移出自选' : '加入自选'} className={watched ? 'is-active' : ''} onClick={() => onToggleWatch(item)}>
                        <Star size={17} fill={watched ? 'currentColor' : 'none'} />
                      </IconButton>
                    </div>
                    <div className="mobile-metrics">
                      <span><small>研究评分</small><strong className="numeric">{formatNumber(item.score, 1)}</strong></span>
                      <span><small>近1年</small><ValueChange value={item.return1y} /></span>
                      <span><small>上涨概率</small><strong className="numeric">{probability === null ? '--' : formatPercent(probability, 1)}</strong></span>
                    </div>
                    <div className="mobile-fund-footer">
                      <div>
                        <ToneBadge label={item.signal?.label} tone={normalizeTone(item.signal?.tone, item.signal?.label)} />
                        <RiskBadge level={item.riskLevel} />
                      </div>
                      <button className="text-button" type="button" onClick={() => onAnalyze(item)}>
                        <Eye size={15} />查看分析
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </>
        ) : null}
      </section>

      <footer className="risk-note">
        模型结果仅用于研究与模拟，不构成基金推荐或收益承诺。基金净值存在波动，历史表现不代表未来。
      </footer>
    </div>
  );
}


