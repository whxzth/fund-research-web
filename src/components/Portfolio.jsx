import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BriefcaseBusiness,
  Edit3,
  Eye,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Star,
  Trash2,
  WalletCards,
  BellRing,
  Check,
  CalendarClock,
  Download,
  Upload,
  X,
} from 'lucide-react';
import { fetchFundAnalysis, formatApiError, searchFunds } from '../lib/apiAdapter.js';
import { dismissPortfolioReminder, exportPortfolioState, fetchPortfolioBackups, fetchPortfolioProfessional, fetchPortfolioRisk, fetchPortfolioState, importPortfolioState, restorePortfolioBackup, savePortfolioState } from '../lib/apiClient.js';
import { useLocalStorage } from '../hooks/useLocalStorage.js';
import { finiteNumber } from '../lib/numeric.js';
import PortfolioProfessionalPanel from './PortfolioProfessionalPanel.jsx';
import {
  EmptyState,
  IconButton,
  ToneBadge,
  ValueChange,
  formatCurrency,
  formatNumber,
} from './Common.jsx';

function finite(value, fallback = 0) {
  return finiteNumber(value) ?? fallback;
}

function mergeRecords(remote, local, limit = 2000) {
  const merged = new Map();
  const append = (items) => (Array.isArray(items) ? items : []).forEach((item, index) => {
    const key = String(item?.id || [item?.code, item?.date, item?.savedAt, item?.executedAt, item?.type, index].filter(Boolean).join(':'));
    merged.set(key, item);
  });
  append(remote);
  append(local);
  return [...merged.values()].slice(-limit);
}
function HoldingModal({ holding, onClose, onSave }) {
  const [form, setForm] = useState({
    id: holding?.id || '',
    code: holding?.code || '',
    name: holding?.name || '',
    type: holding?.type || '',
    shares: holding?.shares || '',
    cost: holding?.cost || '',
    latestNav: holding?.latestNav || '',
    navDate: holding?.navDate || '',
  });
  const [query, setQuery] = useState(holding ? `${holding.name} ${holding.code}` : '');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dialogRef = useRef(null);

  useEffect(() => {
    const keyword = query.trim();
    if (holding || keyword.length < 2 || keyword.includes(form.code)) {
      setResults([]);
      return undefined;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setSearching(true);
      searchFunds(keyword, { signal: controller.signal })
        .then((data) => setResults(Array.isArray(data?.items) ? data.items : []))
        .catch(() => setResults([]))
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [form.code, holding, query]);

  useEffect(() => {
    function closeOnEscape(event) {
      if (event.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', closeOnEscape);
    dialogRef.current?.focus();
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [onClose]);

  function selectFund(item) {
    setForm((current) => ({ ...current, code: String(item.code), name: item.name || '', type: item.type || '' }));
    setQuery(`${item.name} ${item.code}`);
    setResults([]);
  }

  async function submit(event) {
    event.preventDefault();
    setError('');
    if (!/^\d{6}$/.test(form.code)) {
      setError('请选择有效的六位基金代码。');
      return;
    }
    setSaving(true);
    let resolved = { ...form };
    try {
      const analysis = await fetchFundAnalysis(form.code);
      resolved = {
        ...resolved,
        name: resolved.name || analysis?.fund?.name || form.code,
        type: resolved.type || analysis?.fund?.type || '基金',
        latestNav: analysis?.fund?.latestNav ?? analysis?.metrics?.latestNav ?? resolved.latestNav ?? resolved.cost,
        navDate: analysis?.fund?.navDate || analysis?.asOf || resolved.navDate,
      };
    } catch (requestError) {
      if (!resolved.latestNav) resolved.latestNav = resolved.cost;
      if (!resolved.name) resolved.name = resolved.code;
      const message = formatApiError(requestError);
      if (!resolved.cost) {
        setError(message);
        setSaving(false);
        return;
      }
    }
    onSave({
      ...resolved,
      id: resolved.id || `${resolved.code}-${Date.now()}`,
      shares: Number(resolved.shares),
      cost: Number(resolved.cost),
      latestNav: Number(resolved.latestNav || resolved.cost),
      updatedAt: new Date().toISOString(),
    });
    setSaving(false);
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="holding-modal" role="dialog" aria-modal="true" aria-labelledby="holding-modal-title" tabIndex="-1" ref={dialogRef}>
        <div className="modal-heading">
          <div><h2 id="holding-modal-title">{holding ? '编辑模拟持仓' : '添加模拟持仓'}</h2><p>份额与持仓成本按单位净值填写</p></div>
          <IconButton label="关闭" onClick={onClose}><X size={18} /></IconButton>
        </div>
        <form onSubmit={submit}>
          {!holding ? (
            <div className="modal-search-wrap">
              <label className="form-field">
                <span>搜索基金</span>
                <div className="input-with-icon"><Search size={16} /><input value={query} onChange={(event) => { setQuery(event.target.value); setForm((current) => ({ ...current, code: '', name: '' })); }} placeholder="基金名称或代码" autoFocus /></div>
              </label>
              {query.trim().length >= 2 && !form.code ? (
                <div className="search-popover modal-search-results">
                  {searching ? <span className="search-message">正在搜索…</span> : null}
                  {!searching && results.length === 0 ? <span className="search-message">未找到匹配基金</span> : null}
                  {results.map((item) => (
                    <button type="button" key={item.code} onClick={() => selectFund(item)}>
                      <span><strong>{item.name}</strong><small>{item.type || '基金'}</small></span><b className="numeric">{item.code}</b>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {form.code ? (
            <div className="selected-fund-line">
              <span><strong>{form.name || form.code}</strong><small>{form.type || '基金'}</small></span>
              <b className="numeric">{form.code}</b>
            </div>
          ) : null}

          <div className="modal-form-grid">
            <label className="form-field">
              <span>持有份额</span>
              <input type="number" min="0.01" step="0.01" value={form.shares} onChange={(event) => setForm((current) => ({ ...current, shares: event.target.value }))} required />
            </label>
            <label className="form-field">
              <span>平均成本净值</span>
              <input type="number" min="0.0001" step="0.0001" value={form.cost} onChange={(event) => setForm((current) => ({ ...current, cost: event.target.value }))} required />
            </label>
          </div>
          {error ? <p className="form-error">{error}</p> : null}
          <div className="modal-actions">
            <button className="button button-secondary" type="button" onClick={onClose}>取消</button>
            <button className="button button-primary" type="submit" disabled={saving || !form.code}>
              {saving ? <LoaderCircle className="spin" size={16} /> : null}{saving ? '正在读取净值' : '保存持仓'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function Portfolio({ holdings, setHoldings, watchlist, onToggleWatch, onAnalyze }) {
  const [editing, setEditing] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMessage, setRefreshMessage] = useState('');
  const [settings, setSettings] = useLocalStorage('nav-research-portfolio-settings-v1', { cash: 0, reserve: 20, maxWeight: 30, lossTolerance: 15 });
  const [savedPlans, setSavedPlans] = useLocalStorage('nav-research-plans-v1', []);
  const [reminders, setReminders] = useLocalStorage('nav-research-reminders-v1', []);
  const [transactions, setTransactions] = useLocalStorage('nav-research-transactions-v1', []);
  const [portfolioHydrated, setPortfolioHydrated] = useState(false);
  const backupInputRef = useRef(null);
  const portfolioRevisionRef = useRef(null);
  const [transactionType, setTransactionType] = useState('deposit');
  const [transactionAmount, setTransactionAmount] = useState('');
  const [transactionNote, setTransactionNote] = useState('');
  const [riskReport, setRiskReport] = useState(null);
  const [riskLoading, setRiskLoading] = useState(false);
  const [professionalReport, setProfessionalReport] = useState(null);
  const [professionalLoading, setProfessionalLoading] = useState(false);
  const [professionalError, setProfessionalError] = useState('');
  const [backupList, setBackupList] = useState([]);

  useEffect(() => {
    fetchPortfolioBackups()
      .then((payload) => setBackupList(Array.isArray(payload?.backups) ? payload.backups : []))
      .catch(() => setBackupList([]));
  }, []);
  useEffect(() => {
    if (!holdings?.length) { setRiskReport(null); return undefined; }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setRiskLoading(true);
      fetchPortfolioRisk({ holdings, cash: settings.cash, signal: controller.signal })
        .then((report) => { if (!controller.signal.aborted) setRiskReport(report); })
        .catch(() => { if (!controller.signal.aborted) setRiskReport(null); })
        .finally(() => { if (!controller.signal.aborted) setRiskLoading(false); });
    }, 600);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [holdings, settings.cash]);
  useEffect(() => {
    if (!holdings?.length) {
      setProfessionalReport(null);
      setProfessionalError('');
      return undefined;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setProfessionalLoading(true);
      setProfessionalError('');
      const validTargets = holdings.every((holding) => Number(holding.targetWeight) > 0);
      const targetWeights = validTargets
        ? Object.fromEntries(holdings.map((holding) => [String(holding.code), Number(holding.targetWeight)]))
        : null;
      if (targetWeights) {
        const targetSum = Object.values(targetWeights).reduce((sum, value) => sum + value, 0);
        if (targetSum < 1) targetWeights.__CASH__ = 1 - targetSum;
      }
      fetchPortfolioProfessional({
        holdings,
        cash: settings.cash,
        targetWeights,
        constraints: {
          maxWeight: finite(settings.maxWeight, 30) / 100,
          minCashWeight: finite(settings.reserve, 20) / 100,
        },
        signal: controller.signal,
      })
        .then((report) => { if (!controller.signal.aborted) setProfessionalReport(report); })
        .catch((requestError) => {
          if (!controller.signal.aborted) {
            setProfessionalReport(null);
            setProfessionalError(formatApiError(requestError));
          }
        })
        .finally(() => { if (!controller.signal.aborted) setProfessionalLoading(false); });
    }, 850);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [holdings, settings.cash, settings.maxWeight, settings.reserve]);

  useEffect(() => {
    let cancelled = false;
    fetchPortfolioState()
      .then((remote) => {
        if (cancelled || !remote?.hasData) return;
        portfolioRevisionRef.current = remote.revision ?? null;
        const remoteSettings = remote.settings || {};
        setSettings({
          cash: finite(remoteSettings.cash),
          reserve: finite(remoteSettings.reserve, 0.2) * 100,
          maxWeight: finite(remoteSettings.maxWeight, 0.35) * 100,
          lossTolerance: finite(remoteSettings.lossTolerance, 0.12) * 100,
        });
        if (Array.isArray(remote.plans)) setSavedPlans(remote.plans);
        if (Array.isArray(remote.reminders)) setReminders(remote.reminders);
        if (Array.isArray(remote.transactions)) setTransactions(remote.transactions);
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setPortfolioHydrated(true); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!portfolioHydrated) return undefined;
    const timer = window.setTimeout(() => {
      savePortfolioState({
        settings: {
          cash: finite(settings.cash),
          reserve: finite(settings.reserve, 20) / 100,
          maxWeight: finite(settings.maxWeight, 30) / 100,
          lossTolerance: finite(settings.lossTolerance, 15) / 100,
        },
        plans: Array.isArray(savedPlans) ? savedPlans : [],
        reminders: Array.isArray(reminders) ? reminders : [],
        transactions: Array.isArray(transactions) ? transactions : [],
      }, { revision: portfolioRevisionRef.current })
        .then((saved) => {
          portfolioRevisionRef.current = saved?.revision ?? portfolioRevisionRef.current;
        })
        .catch(async (error) => {
          if (error?.status !== 409) return;
          try {
            const remote = await fetchPortfolioState();
            portfolioRevisionRef.current = remote?.revision ?? portfolioRevisionRef.current;
            setSavedPlans((current) => mergeRecords(remote?.plans, current, 200));
            setReminders((current) => mergeRecords(remote?.reminders, current, 200));
            setTransactions((current) => mergeRecords(remote?.transactions, current, 2000));
          } catch {
            // Local storage keeps the current edits for the next retry.
          }
        });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [settings, savedPlans, reminders, transactions, portfolioHydrated]);
  const totals = useMemo(() => (holdings || []).reduce((accumulator, holding) => {
    const shares = finite(holding.shares);
    const costValue = shares * finite(holding.cost);
    const marketValue = shares * finite(holding.latestNav, finite(holding.cost));
    accumulator.cost += costValue;
    accumulator.value += marketValue;
    return accumulator;
  }, { cost: 0, value: 0 }), [holdings]);
  const cash = finite(settings.cash);
  const totalAssets = totals.value + cash;
  const profit = totals.value - totals.cost;
  const profitRate = totals.cost ? profit / totals.cost * 100 : 0;
  const allocations = (holdings || []).map((holding) => ({ code: holding.code, name: holding.name || holding.code, value: finite(holding.shares) * finite(holding.latestNav, finite(holding.cost)) })).sort((a, b) => b.value - a.value);
  const maxAllocation = totalAssets ? (allocations[0]?.value || 0) / totalAssets * 100 : 0;
  const reserveRatio = totalAssets ? cash / totalAssets * 100 : 0;
  const riskWarnings = [];
  if (maxAllocation > finite(settings.maxWeight, 30)) riskWarnings.push(`单只基金仓位 ${maxAllocation.toFixed(1)}%，超过上限 ${finite(settings.maxWeight, 30)}%。`);
  if (reserveRatio < finite(settings.reserve, 20)) riskWarnings.push(`现金储备 ${reserveRatio.toFixed(1)}%，低于目标 ${finite(settings.reserve, 20)}%。`);
  if (profitRate < -finite(settings.lossTolerance, 15)) riskWarnings.push(`组合回撤已超过可接受损失 ${finite(settings.lossTolerance, 15)}%。`);

  async function exportBackup() {
    try {
      const payload = await exportPortfolioState();
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'fund-research-portfolio-' + new Date().toISOString().slice(0, 10) + '.json';
      link.click();
      URL.revokeObjectURL(url);
      setRefreshMessage('备份已导出');
    } catch (error) {
      setRefreshMessage(formatApiError(error));
    }
  }

  async function importBackup(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const payload = JSON.parse(await file.text());
      await importPortfolioState(payload);
      window.location.reload();
    } catch (error) {
      setRefreshMessage(error instanceof SyntaxError ? '备份文件不是有效 JSON' : formatApiError(error));
    }
  }

  async function completeReminder(id) {
    try {
      const next = await dismissPortfolioReminder(id);
      if (Array.isArray(next?.reminders)) setReminders(next.reminders);
      setRefreshMessage('提醒已完成');
    } catch (error) {
      setRefreshMessage(formatApiError(error));
    }
  }

  async function restoreBackup(id) {
    if (!window.confirm('恢复备份会覆盖当前组合，且当前状态会先生成一份新备份。继续吗？')) return;
    try {
      await restorePortfolioBackup(id);
      window.location.reload();
    } catch (error) {
      setRefreshMessage(formatApiError(error));
    }
  }
  function addTransaction(event) {
    event.preventDefault();
    const amount = finite(transactionAmount);
    if (!amount || amount <= 0) return;
    const signedAmount = transactionType === 'withdrawal' ? -amount : amount;
    if (cash + signedAmount < 0) return;
    setSettings((current) => ({ ...current, cash: cash + signedAmount }));
    setTransactions((current) => [{ id: `${Date.now()}`, type: transactionType, amount: signedAmount, note: transactionNote.trim(), date: new Date().toISOString().slice(0, 10) }, ...(Array.isArray(current) ? current : [])].slice(0, 100));
    setTransactionAmount('');
    setTransactionNote('');
  }
  function saveHolding(holding) {
    setHoldings((current) => {
      const exists = current.some((item) => item.id === holding.id);
      return exists ? current.map((item) => item.id === holding.id ? holding : item) : [...current, holding];
    });
    setModalOpen(false);
    setEditing(null);
  }

  function removeHolding(holding) {
    if (!window.confirm(`确认删除 ${holding.name || holding.code} 的模拟持仓？`)) return;
    setHoldings((current) => current.filter((item) => item.id !== holding.id));
  }

  async function refreshQuotes() {
    if (!holdings?.length) return;
    setRefreshing(true);
    setRefreshMessage('');
    const results = await Promise.allSettled(holdings.map((holding) => fetchFundAnalysis(holding.code)));
    let updatedCount = 0;
    setHoldings((current) => current.map((holding, index) => {
      const item = results[index];
      if (item?.status !== 'fulfilled') return holding;
      const analysis = item.value;
      const latestNav = analysis?.fund?.latestNav ?? analysis?.metrics?.latestNav;
      const normalizedNav = finiteNumber(latestNav);
      if (normalizedNav === null || normalizedNav <= 0) return holding;
      updatedCount += 1;
      return {
        ...holding,
        latestNav: normalizedNav,
        navDate: analysis?.fund?.navDate || analysis?.asOf || holding.navDate,
        updatedAt: new Date().toISOString(),
      };
    }));
    setRefreshMessage(`已更新 ${updatedCount}/${holdings.length} 只基金`);
    setRefreshing(false);
  }

  return (
    <div className="view-stack">
      <section className="portfolio-summary">
        <div className="portfolio-total">
          <span><WalletCards size={18} />模拟总资产</span>
          <strong className="numeric">{formatCurrency(totalAssets)}</strong>
          <small>{holdings.length} 项持仓 · 现金 {formatCurrency(cash, true)}</small>
        </div>
        <div className="portfolio-stat"><span>持仓成本</span><strong className="numeric">{formatCurrency(totals.cost)}</strong><small>累计投入</small></div>
        <div className="portfolio-stat"><span>浮动盈亏</span><strong className={`numeric ${profit > 0 ? 'positive' : profit < 0 ? 'negative' : ''}`}>{profit > 0 ? '+' : ''}{formatCurrency(profit)}</strong><ValueChange value={profitRate} /></div>
        <div className="portfolio-actions">
          <button className="button button-secondary" type="button" onClick={exportBackup}>
            <Download size={16} />备份
          </button>
          <button className="button button-secondary" type="button" onClick={() => backupInputRef.current?.click()}>
            <Upload size={16} />恢复
          </button>
          <input ref={backupInputRef} className="sr-only" type="file" accept="application/json,.json" onChange={importBackup} />          <button className="button button-secondary" type="button" onClick={refreshQuotes} disabled={refreshing || !holdings.length}>
            <RefreshCw className={refreshing ? 'spin' : ''} size={16} />{refreshMessage || '更新净值'}
          </button>
          <button className="button button-primary" type="button" onClick={() => { setEditing(null); setModalOpen(true); }}>
            <Plus size={16} />添加持仓
          </button>
        </div>
      </section>

      <section className="data-panel portfolio-controls-panel">
        <div className="panel-heading"><div><h2>组合约束</h2><p>用于仓位与现金风险提示，不连接真实账户</p></div><span className="panel-heading-icon" aria-hidden="true"><BriefcaseBusiness size={18} /></span></div>
        <div className="portfolio-controls">
          <label className="form-field"><span>可用现金</span><input type="number" min="0" step="100" value={settings.cash} onChange={(event) => setSettings((current) => ({ ...current, cash: event.target.value }))} /></label>
          <label className="form-field"><span>现金储备目标（%）</span><input type="number" min="0" max="100" step="1" value={settings.reserve} onChange={(event) => setSettings((current) => ({ ...current, reserve: event.target.value }))} /></label>
          <label className="form-field"><span>单只基金上限（%）</span><input type="number" min="1" max="100" step="1" value={settings.maxWeight} onChange={(event) => setSettings((current) => ({ ...current, maxWeight: event.target.value }))} /></label>
          <label className="form-field"><span>可接受亏损（%）</span><input type="number" min="1" max="100" step="1" value={settings.lossTolerance} onChange={(event) => setSettings((current) => ({ ...current, lossTolerance: event.target.value }))} /></label>
        </div>
        <div className="portfolio-risk-grid"><div><small>现金占比</small><strong className="numeric">{reserveRatio.toFixed(1)}%</strong></div><div><small>最高单项仓位</small><strong className="numeric">{maxAllocation.toFixed(1)}%</strong></div><div><small>可投资资产</small><strong className="numeric">{formatCurrency(totalAssets - cash, true)}</strong></div><div><small>风险提示</small><strong>{riskWarnings.length ? `${riskWarnings.length} 项` : '正常'}</strong></div></div>
        {riskWarnings.length ? <div className="portfolio-warning-list">{riskWarnings.map((warning) => <span key={warning}>{warning}</span>)}</div> : null}
        <form className="transaction-form" onSubmit={addTransaction}>
          <span className="field-label">资金流水</span>
          <select value={transactionType} onChange={(event) => setTransactionType(event.target.value)}><option value="deposit">转入现金</option><option value="withdrawal">转出现金</option></select>
          <input type="number" min="0.01" step="100" placeholder="金额" value={transactionAmount} onChange={(event) => setTransactionAmount(event.target.value)} required />
          <input type="text" maxLength="40" placeholder="备注" value={transactionNote} onChange={(event) => setTransactionNote(event.target.value)} />
          <button className="button button-secondary" type="submit"><Plus size={16} />记一笔</button>
        </form>
        {transactions?.length ? <div className="transaction-list">{transactions.slice(0, 5).map((item) => <span key={item.id}>{item.date} · {item.type === 'withdrawal' ? '转出' : '转入'} <b className="numeric">{formatCurrency(Math.abs(Number(item.amount)))}</b>{item.note ? ` · ${item.note}` : ''}</span>)}</div> : null}
      </section>
      <section className="data-panel portfolio-risk-model-panel">
        <div className="panel-heading"><div><h2>组合风险体检</h2><p>{riskLoading ? '正在按最新数据重算' : '集中度、波动率与压力情景'}</p></div><span className="panel-heading-icon" aria-hidden="true"><ShieldAlert size={18} /></span></div>
        {riskReport ? (
          <>
            <div className="portfolio-risk-grid">
              <div><small>有效持仓数</small><strong className="numeric">{Number(riskReport.concentration?.effectivePositions || 0).toFixed(1)}</strong></div>
              <div><small>年化波动率</small><strong className="numeric">{riskReport.annualizedVolatility == null ? '--' : `${(Number(riskReport.annualizedVolatility) * 100).toFixed(1)}%`}</strong></div>
              <div><small>95%日 VaR</small><strong className="numeric">{riskReport.dailyVar95 == null ? '--' : `${(Number(riskReport.dailyVar95) * 100).toFixed(2)}%`}</strong></div>
              <div><small>最大历史回撤</small><strong className="numeric negative">{riskReport.maxObservedDrawdown == null ? '--' : `${(Number(riskReport.maxObservedDrawdown) * 100).toFixed(1)}%`}</strong></div>
            </div>
            <div className="portfolio-warning-list">
              {(riskReport.warnings || []).map((warning) => <span key={warning}>{warning}</span>)}
              {!riskReport.warnings?.length ? <span>当前未触发集中度警戒；压力情景仍不代表未来收益。</span> : null}
            </div>
            <div className="transaction-list">
              {(riskReport.stress || []).map((item) => <span key={item.shock}>压力 {Number(item.shock * 100).toFixed(0)}%：组合变动 <b className="numeric">{formatCurrency(item.change, true)}</b></span>)}
            </div>
            {riskReport.rebalance?.length ? <div className="transaction-list">{riskReport.rebalance.map((item) => <span key={item.code}>{item.code} 目标 {(Number(item.targetWeight) * 100).toFixed(1)}%：{item.action === 'buy' ? '建议增加' : item.action === 'sell' ? '建议减少' : '偏离可忽略'} <b className="numeric">{formatCurrency(Math.abs(Number(item.deltaValue)), true)}</b></span>)}</div> : null}
          </>
        ) : <EmptyState title={riskLoading ? '正在计算组合风险' : '风险数据暂不可用'} detail="需要持仓净值和可用的历史分析数据；数据缺失时会明确标注，不会填充虚构数值。" />}
      </section>
      <PortfolioProfessionalPanel report={professionalReport} loading={professionalLoading} error={professionalError} />

      <section className="data-panel plan-library-panel">
        <div className="panel-heading">
          <div><h2>计划与提醒</h2><p>{savedPlans?.length || 0} 个保存计划 · {reminders?.filter((item) => !item.dismissedAt).length || 0} 个未完成提醒</p></div>
          <span className="panel-heading-icon" aria-hidden="true"><CalendarClock size={18} /></span>
        </div>
        {savedPlans?.length ? (
          <div className="saved-plan-list">
            {savedPlans.slice(0, 6).map((plan) => (
              <article className="saved-plan-row" key={String(plan.code) + '-' + String(plan.savedAt || plan.id || '')}>
                <div><strong>{plan.name || plan.code}</strong><small className="numeric">{plan.code} · {plan.actionLabel || '等待确认'}</small></div>
                <div><span>目标 {(Number(plan.targetWeight || 0) * 100).toFixed(1)}%</span><small>复核 {plan.reviewDate || '--'}</small></div>
                <BellRing size={15} />
              </article>
            ))}
          </div>
        ) : <EmptyState title="还没有保存计划" detail="在基金分析页保存计划后，会在这里集中复核。" />}
        {reminders?.length ? (
          <div className="saved-plan-list reminder-list">
            {reminders.filter((item) => !item.dismissedAt).slice(0, 8).map((item) => (
              <article className="saved-plan-row" key={item.id || item.code + item.date}>
                <div><strong>{item.name || item.code}</strong><small>{item.type || '计划复核'} · {item.date || '--'}</small></div>
                <button className="icon-button" type="button" title="完成提醒" aria-label="完成提醒" onClick={() => completeReminder(item.id)}><Check size={15} /></button>
              </article>
            ))}
          </div>
        ) : <p className="table-subtext">暂无待处理提醒</p>}
        {backupList.length ? (
          <div className="saved-plan-list backup-list">
            <div className="panel-heading"><div><h3>最近自动备份</h3><p>导入或恢复前会保留旧状态</p></div><span className="panel-heading-icon panel-heading-icon-compact" aria-hidden="true"><Download size={16} /></span></div>
            {backupList.slice(0, 4).map((backup) => (
              <article className="saved-plan-row" key={backup.id}>
                <div><strong>备份 #{backup.id}</strong><small>{backup.createdAt || '--'} · {backup.holdings || 0} 项持仓</small></div>
                <button className="button button-secondary" type="button" onClick={() => restoreBackup(backup.id)}>恢复</button>
              </article>
            ))}
          </div>
        ) : null}
      </section>      <section className="data-panel holdings-panel">
        <div className="panel-heading">
          <div><h2>模拟持仓</h2><p>按最新可得净值估算</p></div>
        </div>
        {!holdings?.length ? (
          <EmptyState
            title="尚未添加持仓"
            detail="添加基金、持有份额和平均成本后开始跟踪。"
            action={<button className="button button-primary" type="button" onClick={() => setModalOpen(true)}><Plus size={16} />添加持仓</button>}
          />
        ) : (
          <>
            <div className="table-wrap desktop-table">
              <table className="data-table holdings-table">
                <thead><tr><th>基金</th><th>持有份额</th><th>平均成本</th><th>最新净值</th><th>市值</th><th>持仓盈亏</th><th>仓位</th><th><span className="sr-only">操作</span></th></tr></thead>
                <tbody>
                  {holdings.map((holding) => {
                    const shares = finite(holding.shares);
                    const costValue = shares * finite(holding.cost);
                    const marketValue = shares * finite(holding.latestNav, finite(holding.cost));
                    const itemProfit = marketValue - costValue;
                    const itemRate = costValue ? itemProfit / costValue * 100 : 0;
                    const allocation = totalAssets ? marketValue / totalAssets * 100 : 0;
                    return (
                      <tr key={holding.id}>
                        <td className="fund-identity-cell"><button className="fund-name-button" type="button" onClick={() => onAnalyze(holding)}><strong>{holding.name}</strong><span><b className="numeric">{holding.code}</b>{holding.type ? ` · ${holding.type}` : ''}</span></button></td>
                        <td className="numeric">{formatNumber(shares, 2)}</td>
                        <td className="numeric">{formatNumber(holding.cost, 4)}</td>
                        <td><strong className="numeric">{formatNumber(holding.latestNav, 4)}</strong><small className="table-subtext">{holding.navDate || '--'}</small></td>
                        <td className="numeric">{formatCurrency(marketValue)}</td>
                        <td><strong className={`numeric ${itemProfit > 0 ? 'positive' : itemProfit < 0 ? 'negative' : ''}`}>{itemProfit > 0 ? '+' : ''}{formatCurrency(itemProfit)}</strong><ValueChange value={itemRate} /></td>
                        <td><div className="allocation-cell"><span><i style={{ width: `${allocation}%` }} /></span><b className="numeric">{formatNumber(allocation, 1)}%</b>{holding.targetWeight ? <small>目标 {(Number(holding.targetWeight) * 100).toFixed(1)}%</small> : null}</div></td>
                        <td><div className="row-actions"><IconButton label="编辑持仓" onClick={() => { setEditing(holding); setModalOpen(true); }}><Edit3 size={16} /></IconButton><IconButton label="删除持仓" className="danger-action" onClick={() => removeHolding(holding)}><Trash2 size={16} /></IconButton></div></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="mobile-holdings-list">
              {holdings.map((holding) => {
                const shares = finite(holding.shares);
                const costValue = shares * finite(holding.cost);
                const marketValue = shares * finite(holding.latestNav, finite(holding.cost));
                const itemProfit = marketValue - costValue;
                const itemRate = costValue ? itemProfit / costValue * 100 : 0;
                return (
                  <article className="mobile-holding-row" key={holding.id}>
                    <div><button type="button" onClick={() => onAnalyze(holding)}><strong>{holding.name}</strong><span className="numeric">{holding.code}</span></button><strong className="numeric">{formatCurrency(marketValue)}</strong></div>
                    <div className="mobile-metrics"><span><small>份额</small><b className="numeric">{formatNumber(shares, 2)}</b></span><span><small>最新净值</small><b className="numeric">{formatNumber(holding.latestNav, 4)}</b></span><span><small>持仓盈亏</small><ValueChange value={itemRate} /></span></div>
                    <div className="mobile-fund-footer"><span className={`numeric ${itemProfit > 0 ? 'positive' : itemProfit < 0 ? 'negative' : ''}`}>{itemProfit > 0 ? '+' : ''}{formatCurrency(itemProfit)}</span><div><IconButton label="编辑持仓" onClick={() => { setEditing(holding); setModalOpen(true); }}><Edit3 size={16} /></IconButton><IconButton label="删除持仓" className="danger-action" onClick={() => removeHolding(holding)}><Trash2 size={16} /></IconButton></div></div>
                  </article>
                );
              })}
            </div>
          </>
        )}
      </section>

      <section className="data-panel watchlist-panel">
        <div className="panel-heading">
          <div><h2>自选基金</h2><p>{watchlist?.length || 0} 只关注</p></div>
          <Star size={18} />
        </div>
        {!watchlist?.length ? <EmptyState title="自选列表为空" detail="在市场筛选或基金分析中点击星标即可加入。" /> : (
          <div className="watchlist-grid">
            {watchlist.map((item) => (
              <article className="watchlist-item" key={item.code}>
                <button type="button" onClick={() => onAnalyze(item)}><span><strong>{item.name || item.code}</strong><small className="numeric">{item.code} · {item.type || '基金'}</small></span><Eye size={16} /></button>
                <div><ToneBadge label={item.signal?.label || '待更新'} tone={item.signal?.tone ? item.signal.tone : 'neutral'} /><IconButton label="移出自选" className="is-active" onClick={() => onToggleWatch(item)}><Star size={16} fill="currentColor" /></IconButton></div>
              </article>
            ))}
          </div>
        )}
      </section>

      <footer className="risk-note">
        模拟持仓仅保存在当前浏览器，不连接真实账户，也不会发起任何交易。
      </footer>

      {modalOpen ? <HoldingModal holding={editing} onClose={() => { setModalOpen(false); setEditing(null); }} onSave={saveHolding} /> : null}
    </div>
  );
}

