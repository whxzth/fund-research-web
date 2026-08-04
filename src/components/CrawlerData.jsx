import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Database, Download, Play, RefreshCw, Search, ShieldAlert, Upload } from 'lucide-react';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  ToneBadge,
  formatNumber,
} from './Common.jsx';
import {
  fetchCrawlerCandidates,
  fetchCrawlerResults,
  fetchCrawlerStatus,
  formatApiError,
  startCrawler,
  syncCrawlerResult,
} from '../lib/apiAdapter.js';

const FIELD_OPTIONS = [
  { value: 'TT_BASIC', label: '基础数据', detail: '概况、经理、净值' },
  { value: 'TT_STANDARD', label: '标准数据', detail: '基础数据 + 三年标准差/夏普' },
  { value: 'TT_MS_FULL', label: '晨星完整数据', detail: '增加晨星五年/十年风险收益' },
];

function displayDate(value) {
  if (!value) return '--';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

function number(value, digits = 2) {
  return value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? '--' : formatNumber(value, digits);
}

function CandidateTable({ title, items, tone }) {
  return (
    <section className="data-panel crawler-candidate-panel">
      <div className="panel-heading"><div><h2>{title}</h2><p>按原爬虫筛选规则排序，结果仅供研究</p></div><ToneBadge label={`${items.length} 只`} tone={tone} /></div>
      {!items.length ? <EmptyState title="暂无候选" detail="先同步或运行爬虫，生成 result.csv 后再筛选。" /> : (
        <div className="table-wrap desktop-table">
          <table className="data-table crawler-table">
            <thead><tr><th>基金</th><th>类型</th><th>规模（亿）</th><th>经理任职</th><th>三年夏普</th><th>综合费率</th></tr></thead>
            <tbody>{items.slice(0, 10).map((item) => (
              <tr key={`${item.profile}-${item.code}`}>
                <td className="fund-identity-cell"><strong>{item.name || item.code}</strong><span className="numeric">{item.code}</span></td>
                <td>{item.type || '--'}</td>
                <td className="numeric">{number(item.size, 1)}</td>
                <td className="numeric">{number(item.tenureYears, 1)} 年</td>
                <td className="numeric">{number(item.sharpe3y, 2)}</td>
                <td className="numeric">{item.totalFee === null ? '--' : `${number(item.totalFee, 3)}%`}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function CrawlerData() {
  const [status, setStatus] = useState(null);
  const [candidates, setCandidates] = useState(null);
  const [results, setResults] = useState(null);
  const [query, setQuery] = useState('');
  const [type, setType] = useState('');
  const [fieldMode, setFieldMode] = useState('TT_STANDARD');
  const [limit, setLimit] = useState('10');
  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(async (signal) => {
    try {
      const [nextStatus, nextCandidates, nextResults] = await Promise.all([
        fetchCrawlerStatus({ signal }),
        fetchCrawlerCandidates('both', { signal }),
        fetchCrawlerResults({ query, type, limit: 50, offset: 0, signal }),
      ]);
      if (signal?.aborted) return;
      setStatus(nextStatus);
      setCandidates(nextCandidates);
      setResults(nextResults);
      setError('');
    } catch (requestError) {
      if (!signal?.aborted) setError(formatApiError(requestError));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [query, type]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    if (status?.job?.state !== 'running') return undefined;
    const timer = window.setInterval(() => {
      const controller = new AbortController();
      load(controller.signal).finally(() => controller.abort());
    }, 2000);
    return () => window.clearInterval(timer);
  }, [load, status?.job?.state]);

  const running = status?.job?.state === 'running';
  const types = useMemo(() => results?.types || status?.columns?.filter((item) => item === '基金类型') || [], [results, status]);
  const fieldLabel = FIELD_OPTIONS.find((option) => option.value === fieldMode)?.label || fieldMode;

  async function refresh() {
    setLoading(true);
    setMessage('');
    const controller = new AbortController();
    await load(controller.signal);
    controller.abort();
  }

  async function runCrawl() {
    setActionBusy(true);
    setMessage('');
    try {
      const parsedLimit = limit.trim() ? Number(limit) : null;
      const job = await startCrawler({ fields: fieldMode, limit: parsedLimit, resume: true });
      setMessage(`已启动${fieldLabel}任务${parsedLimit ? `，试爬 ${parsedLimit} 只` : '，全量任务可能需要较长时间'}。`);
      setStatus((current) => ({ ...current, job }));
    } catch (requestError) {
      setError(formatApiError(requestError));
    } finally {
      setActionBusy(false);
    }
  }

  async function syncResult() {
    setActionBusy(true);
    setMessage('');
    try {
      const result = await syncCrawlerResult();
      setMessage(result?.message || (result?.copied ? `已同步 ${result.rowCount} 条记录。` : '没有可同步的结果。'));
      await refresh();
    } catch (requestError) {
      setError(formatApiError(requestError));
    } finally {
      setActionBusy(false);
    }
  }

  if (loading && !status) return <LoadingState label="正在读取爬虫状态" />;
  if (error && !status) return <ErrorState title="爬虫数据服务不可用" detail={error} action={<button className="button button-secondary" type="button" onClick={refresh}><RefreshCw size={15} />重试</button>} />;

  return (
    <div className="view-stack crawler-view">
      <section className="crawler-hero">
        <div><span className="eyebrow"><Database size={14} />数据采集</span><h2>FundCrawler 数据中心</h2><p>完整保留原项目的异步爬取、限速重试、晨星扩展字段、错误重爬和候选池分析。</p></div>
        <div className="crawler-hero-actions"><button className="button button-secondary" type="button" onClick={syncResult} disabled={actionBusy || running}><Upload size={15} />同步原文件夹结果</button><button className="button button-secondary" type="button" onClick={refresh} disabled={loading}><RefreshCw size={15} />刷新状态</button></div>
      </section>

      <section className="summary-strip crawler-summary">
        <div className="summary-stat"><span className="summary-icon"><Database size={17} /></span><div><span>数据记录</span><strong className="numeric">{formatNumber(status?.rowCount || 0, 0)}</strong><small>{status?.resultExists ? '已发现 result.csv' : '等待生成 result.csv'}</small></div></div>
        <div className="summary-stat"><span className="summary-icon"><CheckCircle2 size={17} /></span><div><span>数据状态</span><strong>{status?.resultExists ? '可用' : '未生成'}</strong><small>{displayDate(status?.lastModified)}</small></div></div>
        <div className="summary-stat"><span className="summary-icon"><ShieldAlert size={17} /></span><div><span>候选池</span><strong className="numeric">{(candidates?.bond?.length || 0) + (candidates?.equity?.length || 0)}</strong><small>稳健仓 + 收益仓</small></div></div>
        <div className="summary-stat"><span className="summary-icon"><Download size={17} /></span><div><span>原始结果</span><strong>{status?.originalResultAvailable ? '可同步' : '未发现'}</strong><small>Downloads/FundCrawler-Release</small></div></div>
      </section>

      <section className="data-panel crawler-control-panel">
        <div className="panel-heading"><div><h2>爬取任务</h2><p>默认先试爬少量基金验证网络和依赖，再决定是否运行全量。</p></div><Play size={18} /></div>
        <div className="crawler-controls">
          <label className="form-field"><span>数据范围</span><select value={fieldMode} onChange={(event) => setFieldMode(event.target.value)} disabled={running}>{FIELD_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label} · {option.detail}</option>)}</select></label>
          <label className="form-field"><span>数量（留空为全量）</span><input type="number" min="1" max="23529" value={limit} onChange={(event) => setLimit(event.target.value)} disabled={running} placeholder="10" /></label>
          <div className="crawler-run-action"><button className="button button-primary" type="button" onClick={runCrawl} disabled={actionBusy || running}><Play size={15} />{running ? '任务运行中' : '启动爬取'}</button>{status?.job ? <span className="crawler-job-state">{status.job.state === 'completed' ? '上次任务已完成' : status.job.state === 'failed' ? '上次任务失败' : `已运行 ${fieldLabel}`}</span> : null}</div>
        </div>
        {running ? <div className="crawler-progress"><span>正在运行，页面每 2 秒刷新任务状态。</span><span className="numeric">{status.job.logs?.at(-1) || '等待爬虫输出…'}</span></div> : null}
        {message ? <p className="crawler-message" role="status">{message}</p> : null}
        {error ? <p className="form-error">{error}</p> : null}
      </section>

      <div className="crawler-candidate-grid"><CandidateTable title="稳健仓候选" items={candidates?.bond || []} tone="positive" /><CandidateTable title="收益仓候选" items={candidates?.equity || []} tone="warning" /></div>

      <section className="data-panel crawler-results-panel">
        <div className="panel-heading"><div><h2>爬虫结果浏览</h2><p>{results?.total || 0} 条匹配记录，最多展示 50 条</p></div><Search size={18} /></div>
        <div className="crawler-result-filters"><label className="search-field"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="基金代码、简称或管理人" /></label><select value={type} onChange={(event) => setType(event.target.value)}><option value="">全部基金类型</option>{types.map((item) => <option key={item} value={item}>{item}</option>)}</select></div>
        {!results?.items?.length ? <EmptyState title="暂无爬虫结果" detail="运行一次试爬或同步原文件夹中的 result.csv 后，这里会显示扩展字段。" /> : <div className="table-wrap desktop-table"><table className="data-table crawler-table"><thead><tr><th>基金</th><th>基金类型</th><th>基金管理人</th><th>净值</th><th>规模（亿）</th><th>三年标准差</th><th>三年夏普</th></tr></thead><tbody>{results.items.map((item) => <tr key={item.code}><td className="fund-identity-cell"><strong>{item.name || item.code}</strong><span className="numeric">{item.code}</span></td><td>{item.type || '--'}</td><td>{item.company || '--'}</td><td className="numeric">{number(item.nav, 4)}</td><td className="numeric">{number(item.size, 1)}</td><td className="numeric">{number(item.std3y, 2)}</td><td className="numeric">{number(item.sharpe3y, 2)}</td></tr>)}</tbody></table></div>}
      </section>

      <footer className="risk-note">爬虫仅供学习和研究使用。访问前请确认目标网站规则和数据授权，不要对目标网站造成不必要负担；购买基金前请在官方渠道核对数据。</footer>
    </div>
  );
}
