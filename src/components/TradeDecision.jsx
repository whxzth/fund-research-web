import React, { useMemo, useState } from 'react';
import {
  BadgeDollarSign,
  Clipboard,
  Eye,
  ListChecks,
  Search,
  ShieldAlert,
  WalletCards,
} from 'lucide-react';
import { fetchScreener, formatApiError } from '../lib/apiAdapter.js';
import { buildTradeDecisions, DECISION_PERIODS, parseFundCodes } from '../lib/tradeDecision.js';
import { finiteNumber, percentFromRatio } from '../lib/numeric.js';
import { useLocalStorage } from '../hooks/useLocalStorage.js';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SegmentedControl,
  ToneBadge,
  formatCurrency,
  formatNumber,
  formatPercent,
} from './Common.jsx';

const RISK_OPTIONS = [
  { value: 'conservative', label: '稳健' },
  { value: 'balanced', label: '均衡' },
  { value: 'aggressive', label: '进取' },
];

const PERIOD_OPTIONS = Object.entries(DECISION_PERIODS).map(([value, profile]) => ({ value, label: profile.label }));

function finite(value) {
  return finiteNumber(value);
}

function operationTone(action) {
  if (['subscribe', 'buy-etf'].includes(action)) return 'positive';
  if (['redeem', 'sell-etf'].includes(action)) return 'negative';
  if (action === 'hold') return 'warning';
  return 'neutral';
}


function navRange(levels) {
  const low = finite(levels?.entryLow);
  const high = finite(levels?.entryHigh);
  return low !== null && high !== null ? `${formatNumber(low, 4)} - ${formatNumber(high, 4)}` : '--';
}

function weight(value) {
  const number = finite(value);
  return number === null ? '--' : formatPercent(number * 100, 1);
}

function DecisionRow({ item, onAnalyze }) {
  const operation = item.operation || {};
  const horizonDecision = item.horizonDecision || {};
  const isBuy = ['subscribe', 'buy-etf'].includes(operation.action);
  const isSell = ['redeem', 'sell-etf'].includes(operation.action);
  const normalizedProbability = finite(horizonDecision.probabilityUp ?? item.forecast?.probabilityUp);
  const upProbability = normalizedProbability ?? percentFromRatio(item.forecast?.directionProbability);
  const confidence = finite(horizonDecision.confidence ?? item.plan?.confidence);
  const currentValue = finite(item.position?.currentValue);
  const warnings = Array.isArray(item.warnings) ? item.warnings : [];
  const invalidation = Array.isArray(item.invalidation) ? item.invalidation : [];

  return (
    <article className={`trade-decision-row trade-${operationTone(operation.action)}`}>
      <header>
        <div className="trade-fund-identity">
          <strong>{item.name || item.code}</strong>
          <span className="numeric">{item.code} · {item.type || '基金'} · 数据 {item.navDate || item.dataAsOf || '--'}</span>
        </div>
        <ToneBadge label={operation.label || '等待复核'} tone={operationTone(operation.action)} />
      </header>

      <div className="trade-command-band">
        <div>
          <small>本次操作</small>
          <strong>{operation.command || operation.label}</strong>
          <span>{isBuy ? '使用本次可用资金，不占用待到账赎回款' : isSell ? `预计处理 ${(Number(operation.fraction || 0) * 100).toFixed(0)}% 持仓` : '本次不提交申购或赎回'}</span>
        </div>
        <div className="trade-command-meta">
          <span><small>当前市值</small><b className="numeric">{currentValue === null ? '--' : formatCurrency(currentValue, true)}</b></span>
          <span><small>当前 / 目标</small><b className="numeric">{weight(item.position?.currentWeight)} / {weight(item.position?.targetWeight)}</b></span>
          <span><small>参考净值</small><b className="numeric">{formatNumber(item.price, 4)}</b></span>
        </div>
      </div>

      <div className="trade-evidence-grid">
        <div><small>模型评估</small><strong>{horizonDecision.label || '短线'} · {horizonDecision.outlookLabel || '待确认'}</strong><span>{horizonDecision.horizon || 20}日上涨概率 {upProbability === null ? '--' : formatPercent(upProbability, 1)} · 评分 {formatNumber(item.score, 1)} · 置信度 {confidence === null ? '--' : formatPercent(confidence * 100, 0)}</span></div>
        <div><small>执行区间</small><strong className="numeric">{navRange(item.levels)}</strong><span>止损 {formatNumber(item.levels?.stopLoss, 4)} · 止盈 {formatNumber(item.levels?.takeProfit, 4)}</span></div>
        <div><small>触发条件</small><strong>{item.trigger || '等待下一次复核'}</strong><span>{invalidation[0] ? `失效：${invalidation[0]}` : `复核：${item.plan?.reviewDate || '--'}`}</span></div>
      </div>

      <footer>
        <div>{warnings.length ? <><ShieldAlert size={14} /><span>{warnings[0]}</span></> : <><ListChecks size={14} /><span>提交前核对申赎状态、费率、限额与截止时间</span></>}</div>
        {onAnalyze ? <button className="text-button" type="button" onClick={() => onAnalyze(item)}><Eye size={15} />完整分析</button> : null}
      </footer>
    </article>
  );
}

export default function TradeDecision({ holdings = [], onAnalyze }) {
  const [portfolioSettings] = useLocalStorage('nav-research-portfolio-settings-v1', { cash: 0 });
  const [input, setInput] = useState('');
  const [risk, setRisk] = useState('balanced');
  const [decisionPeriod, setDecisionPeriod] = useState('short');
  const [tradeBudget, setTradeBudget] = useState(() => {
    const available = finite(portfolioSettings?.cash);
    return String(available !== null && available > 0 ? available : 10000);
  });
  const [payload, setPayload] = useState(null);
  const [requestedCodes, setRequestedCodes] = useState([]);
  const [inputMessage, setInputMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const normalizedHoldings = useMemo(() => (Array.isArray(holdings) ? holdings : []).filter((holding) => /^\d{6}$/.test(String(holding.code || ''))), [holdings]);
  const decisions = useMemo(() => buildTradeDecisions({
    items: Array.isArray(payload?.items) ? payload.items : [],
    holdings: normalizedHoldings,
    tradeBudget: Math.max(0, finite(tradeBudget) ?? 0),
    decisionPeriod,
  }), [decisionPeriod, normalizedHoldings, payload, tradeBudget]);

  function changeRisk(value) {
    setRisk(value);
    if (payload) {
      setPayload(null);
      setRequestedCodes([]);
      setInputMessage('风险偏好已切换，请重新生成操作。');
    }
  }

  function changePeriod(value) {
    setDecisionPeriod(value);
    if (payload) {
      setPayload(null);
      setRequestedCodes([]);
      setInputMessage('决策周期已切换，请重新生成操作。');
    }
  }

  async function evaluate(event) {
    event?.preventDefault();
    const parsed = parseFundCodes(input);
    if (!parsed.codes.length) {
      setInputMessage('请输入至少一个六位基金代码。');
      setPayload(null);
      return;
    }
    if (parsed.overflow) {
      setInputMessage(`一次最多评估 50 只基金，当前超出 ${parsed.overflow} 只。`);
      return;
    }
    setRequestedCodes(parsed.codes);
    setInputMessage([
      `${DECISION_PERIODS[decisionPeriod].label}已识别 ${parsed.codes.length} 只基金`,
      parsed.invalid.length ? `忽略 ${parsed.invalid.length} 项无效内容` : null,
      parsed.duplicateCount ? `合并 ${parsed.duplicateCount} 个重复代码` : null,
    ].filter(Boolean).join('；') + '。');
    setLoading(true);
    setError('');
    try {
      const nextPayload = await fetchScreener({ risk, horizon: DECISION_PERIODS[decisionPeriod].horizon, codes: parsed.codes });
      setPayload(nextPayload || { items: [], failures: [] });
    } catch (requestError) {
      setError(formatApiError(requestError));
      setPayload(null);
    } finally {
      setLoading(false);
    }
  }

  async function copyPlan() {
    if (!decisions.items.length) return;
    const lines = [
      `基金买卖操作计划 · ${DECISION_PERIODS[decisionPeriod].label} · 风险偏好 ${RISK_OPTIONS.find((item) => item.value === risk)?.label || risk}`,
      `本次资金 ${decisions.account.tradeBudget.toFixed(2)} 元 · 计划买入 ${decisions.account.plannedBuyAmount.toFixed(2)} 元 · 预计赎回 ${decisions.account.plannedRedemptionValue.toFixed(2)} 元`,
      '',
      ...decisions.items.map((item, index) => `${index + 1}. ${item.name}（${item.code}）：${item.operation.command}；触发：${item.trigger}`),
      '',
      '赎回款未计入本次可用资金；实际提交前核对申赎状态、费用、限额、净值与截止时间。',
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  const failures = Array.isArray(payload?.failures) ? payload.failures : [];
  const summary = decisions.summary;
  const account = decisions.account;

  return (
    <div className="view-stack trade-decision-view">
      <section className="data-panel trade-control-panel">
        <form onSubmit={evaluate}>
          <label className="trade-code-field" htmlFor="trade-fund-codes">
            <span>基金代码</span>
            <textarea
              id="trade-fund-codes"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder="017437，023350，020900"
              rows={2}
            />
          </label>
          <label className="form-field trade-budget-field">
            <span>本次可用资金（元）</span>
            <input type="number" min="0" max="100000000" step="100" value={tradeBudget} onChange={(event) => setTradeBudget(event.target.value)} />
          </label>
          <div className="trade-risk-field">
            <span className="field-label">风险偏好</span>
            <SegmentedControl label="风险偏好" value={risk} options={RISK_OPTIONS} onChange={changeRisk} />
          </div>
          <div className="trade-period-field">
            <span className="field-label">决策周期</span>
            <SegmentedControl label="决策周期" value={decisionPeriod} options={PERIOD_OPTIONS} onChange={changePeriod} />
          </div>
          <button className="button button-primary trade-evaluate-button" type="submit" disabled={loading}>
            <Search size={16} />{loading ? '正在评估' : '生成买卖操作'}
          </button>
        </form>
        {inputMessage ? <span className="batch-input-message" role="status">{inputMessage}</span> : null}
      </section>

      {payload ? (
        <section className="summary-strip trade-summary" aria-label="操作摘要">
          <div className="summary-stat summary-info"><span className="summary-icon"><ListChecks size={17} /></span><div><span>完成评估</span><strong className="numeric">{summary.analyzed}/{requestedCodes.length}</strong><small>{failures.length ? `${failures.length} 项失败` : '全部完成'}</small></div></div>
          <div className="summary-stat summary-positive"><span className="summary-icon"><BadgeDollarSign size={17} /></span><div><span>计划买入</span><strong className="numeric">{formatCurrency(account.plannedBuyAmount, true)}</strong><small>{summary.buy} 只基金</small></div></div>
          <div className="summary-stat summary-warning"><span className="summary-icon"><WalletCards size={17} /></span><div><span>预计赎回</span><strong className="numeric">{formatCurrency(account.plannedRedemptionValue, true)}</strong><small>{summary.sell} 只基金</small></div></div>
          <div className="summary-stat"><span className="summary-icon"><ShieldAlert size={17} /></span><div><span>剩余资金</span><strong className="numeric">{formatCurrency(account.remainingBudget, true)}</strong><small>不含待到账赎回款</small></div></div>
        </section>
      ) : null}

      {failures.length ? <section className="batch-failures"><strong>未完成评估</strong><span>{failures.map((item) => `${item.code} ${item.message || ''}`).join('；')}</span></section> : null}

      <section className="data-panel trade-results-panel">
        <div className="panel-heading">
          <div><h2>{decisions.period.label}买卖操作清单</h2><p>{decisions.period.horizon} 个交易日窗口 · 减仓优先 · 买入共享同一笔资金预算</p></div>
          <button className="button button-secondary" type="button" onClick={copyPlan} disabled={!decisions.items.length}><Clipboard size={15} />{copied ? '已复制' : '复制操作单'}</button>
        </div>
        {loading ? <LoadingState label={`正在计算${DECISION_PERIODS[decisionPeriod].label}趋势、风险与仓位`} /> : null}
        {!loading && error ? <ErrorState message={error} onRetry={evaluate} /> : null}
        {!loading && !error && !payload ? <EmptyState title="等待基金代码" detail="输入一个或多个六位基金代码后生成本次操作清单。" /> : null}
        {!loading && !error && payload && !decisions.items.length ? <EmptyState title="没有可用评估结果" detail="请检查未完成代码或稍后重试。" /> : null}
        {!loading && !error && decisions.items.length ? (
          <div className="trade-decision-list">
            {decisions.items.map((item) => <DecisionRow key={item.code} item={item} onAnalyze={onAnalyze} />)}
          </div>
        ) : null}
      </section>

      <footer className="risk-note">结果是基于最新可得净值的条件式操作草案，不连接真实账户。普通基金成交净值、申赎费用和到账时间以销售平台最终确认结果为准。</footer>
    </div>
  );
}