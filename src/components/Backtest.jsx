import React, { useMemo, useState } from 'react';
import {
  Banknote,
  CalendarRange,
  CircleDollarSign,
  Clock3,
  Gauge,
  LineChart as LineChartIcon,
  Play,
  ReceiptText,
  RotateCcw,
  ShieldAlert,
  Target,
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
import { formatApiError, runBacktest } from '../lib/apiAdapter.js';
import { finiteNumber } from '../lib/numeric.js';
import {
  ChartTooltip,
  EmptyState,
  ErrorState,
  SegmentedControl,
  ToneBadge,
  ValueChange,
  formatCurrency,
  formatNumber,
  formatPercent,
  normalizeTone,
} from './Common.jsx';

const STRATEGY_OPTIONS = [
  { value: 'signal', label: '研究信号' },
  { value: 'maCross', label: '均线交叉' },
  { value: 'dca', label: '定期投入' },
];

function dateYearsAgo(years) {
  const date = new Date();
  date.setFullYear(date.getFullYear() - years);
  return date.toISOString().slice(0, 10);
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function finite(value, fallback = null) {
  return finiteNumber(value) ?? fallback;
}

function normalizeCurve(result) {
  const raw = Array.isArray(result?.equityCurve) ? result.equityCurve : [];
  const benchmark = Array.isArray(result?.benchmark) ? result.benchmark : [];
  const benchmarkByDate = new Map(benchmark.map((point) => [point.date || point.navDate, finite(point.value ?? point.equity ?? point.nav)]));
  return raw.map((point) => {
    const date = point.date || point.navDate || point.tradeDate;
    return {
      date,
      equity: finite(point.equity ?? point.value ?? point.portfolioValue ?? point.totalAssets),
      benchmark: finite(point.benchmark ?? point.benchmarkValue, benchmarkByDate.get(date)),
    };
  }).filter((point) => point.date && point.equity !== null);
}

function MetricTile({ icon: Icon, label, children, note }) {
  return (
    <div className="backtest-metric">
      <span><Icon size={17} /></span>
      <div>
        <small>{label}</small>
        {children}
        <em>{note}</em>
      </div>
    </div>
  );
}

export default function Backtest({ selectedFund }) {
  const [form, setForm] = useState({
    code: selectedFund?.code || '000001',
    startDate: dateYearsAgo(3),
    endDate: today(),
    strategyType: 'signal',
    initialCash: 100000,
    recurringContribution: 2000,
    feeRate: 0.15,
    slippageRate: 0.1,
    taxRate: 0,
    maxPositionWeight: 100,
    stopLoss: 0,
    takeProfit: 0,
  });
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const metrics = result?.metrics || result?.summary || {};
  const curve = useMemo(() => normalizeCurve(result), [result]);
  const trades = Array.isArray(result?.trades) ? result.trades : [];

  function updateField(field, value) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setLoading(true);
    setError('');
    const strategy = form.strategyType === 'maCross'
      ? { type: 'maCross', fastWindow: 20, slowWindow: 60 }
      : form.strategyType === 'dca'
        ? { type: 'dca', dayOfMonth: 1 }
        : { type: 'signal', horizon: 20 };
    try {
      const data = await runBacktest({
        code: form.code.trim(),
        startDate: form.startDate,
        endDate: form.endDate,
        risk: 'balanced',
        initialCash: Number(form.initialCash),
        strategy,
        recurringContribution: form.strategyType === 'dca' ? Number(form.recurringContribution) : 0,
        feeRate: Number(form.feeRate) / 100,
        slippageRate: Number(form.slippageRate) / 100,
        taxRate: Number(form.taxRate) / 100,
        maxPositionWeight: Number(form.maxPositionWeight) / 100,
        stopLoss: Number(form.stopLoss) / 100,
        takeProfit: Number(form.takeProfit) / 100,
      });
      setResult(data || null);
    } catch (requestError) {
      setError(formatApiError(requestError));
    } finally {
      setLoading(false);
    }
  }

  function resetForm() {
    setForm({
      code: selectedFund?.code || '000001',
      startDate: dateYearsAgo(3),
      endDate: today(),
      strategyType: 'signal',
      initialCash: 100000,
      recurringContribution: 2000,
      feeRate: 0.15,
    slippageRate: 0.1,
    taxRate: 0,
    maxPositionWeight: 100,
    stopLoss: 0,
    takeProfit: 0,
    });
    setResult(null);
    setError('');
  }

  return (
    <div className="view-stack">
      <form className="backtest-workbench" onSubmit={handleSubmit}>
        <div className="backtest-form-heading">
          <div>
            <h2>回测参数</h2>
            <p>成交使用下一可得净值，费用计入现金流</p>
          </div>
          <button className="icon-button" type="button" onClick={resetForm} aria-label="重置参数" title="重置参数">
            <RotateCcw size={17} />
          </button>
        </div>

        <div className="backtest-fields">
          <label className="form-field">
            <span>基金代码</span>
            <div className="input-with-icon"><Target size={16} /><input value={form.code} onChange={(event) => updateField('code', event.target.value)} pattern="\d{6}" required /></div>
          </label>
          <label className="form-field">
            <span>开始日期</span>
            <div className="input-with-icon"><CalendarRange size={16} /><input type="date" value={form.startDate} max={form.endDate} onChange={(event) => updateField('startDate', event.target.value)} required /></div>
          </label>
          <label className="form-field">
            <span>结束日期</span>
            <div className="input-with-icon"><Clock3 size={16} /><input type="date" value={form.endDate} min={form.startDate} max={today()} onChange={(event) => updateField('endDate', event.target.value)} required /></div>
          </label>
          <label className="form-field">
            <span>初始资金</span>
            <div className="input-with-icon"><Banknote size={16} /><input type="number" min="1000" step="1000" value={form.initialCash} onChange={(event) => updateField('initialCash', event.target.value)} required /></div>
          </label>
          <label className="form-field">
            <span>申购费率（%）</span>
            <div className="input-with-icon"><ReceiptText size={16} /><input type="number" min="0" max="5" step="0.01" value={form.feeRate} onChange={(event) => updateField('feeRate', event.target.value)} required /></div>
          </label>
          <label className="form-field">
            <span>滑点（%）</span>
            <div className="input-with-icon"><Gauge size={16} /><input type="number" min="0" max="3" step="0.05" value={form.slippageRate} onChange={(event) => updateField('slippageRate', event.target.value)} required /></div>
          </label>
          <label className="form-field">
            <span>卖出税费（%）</span>
            <div className="input-with-icon"><ReceiptText size={16} /><input type="number" min="0" max="3" step="0.01" value={form.taxRate} onChange={(event) => updateField('taxRate', event.target.value)} required /></div>
          </label>
          <label className="form-field">
            <span>最大仓位（%）</span>
            <div className="input-with-icon"><Target size={16} /><input type="number" min="5" max="100" step="1" value={form.maxPositionWeight} onChange={(event) => updateField('maxPositionWeight', event.target.value)} required /></div>
          </label>
          <label className="form-field">
            <span>止损线（%）</span>
            <div className="input-with-icon"><ShieldAlert size={16} /><input type="number" min="0" max="80" step="1" value={form.stopLoss} onChange={(event) => updateField('stopLoss', event.target.value)} required /></div>
          </label>
          <label className="form-field">
            <span>止盈线（%）</span>
            <div className="input-with-icon"><Target size={16} /><input type="number" min="0" max="500" step="1" value={form.takeProfit} onChange={(event) => updateField('takeProfit', event.target.value)} required /></div>
          </label>          {form.strategyType === 'dca' ? (
            <label className="form-field">
              <span>每月投入</span>
              <div className="input-with-icon"><CircleDollarSign size={16} /><input type="number" min="100" step="100" value={form.recurringContribution} onChange={(event) => updateField('recurringContribution', event.target.value)} required /></div>
            </label>
          ) : null}
        </div>

        <div className="strategy-control">
          <span className="field-label">策略</span>
          <SegmentedControl label="回测策略" value={form.strategyType} options={STRATEGY_OPTIONS} onChange={(value) => updateField('strategyType', value)} />
        </div>
        <button className="button button-primary backtest-submit" type="submit" disabled={loading}>
          <Play size={16} fill="currentColor" />
          {loading ? '正在计算' : '运行回测'}
        </button>
      </form>

      {error ? <section className="data-panel"><ErrorState message={error} onRetry={handleSubmit} /></section> : null}

      {!result && !error ? (
        <section className="data-panel backtest-empty">
          <EmptyState title={loading ? '正在运行回测' : '等待运行'} detail={loading ? '正在对齐交易日与资金流。' : '设置基金、区间和策略后运行回测。'} />
        </section>
      ) : null}

      {result ? (
        <>
          <section className="backtest-summary">
            <MetricTile icon={CircleDollarSign} label="期末资产" note="含剩余现金">
              <strong className="numeric">{formatCurrency(metrics.finalValue ?? metrics.endingValue ?? metrics.totalAssets, true)}</strong>
            </MetricTile>
            <MetricTile icon={LineChartIcon} label="累计收益" note="资金流调整后">
              <ValueChange value={metrics.totalReturn ?? metrics.return} />
            </MetricTile>
            <MetricTile icon={Gauge} label="年化收益" note={metrics.xirr !== undefined ? 'XIRR' : '复合年化'}>
              <ValueChange value={metrics.xirr ?? metrics.annualizedReturn ?? metrics.cagr} />
            </MetricTile>
            <MetricTile icon={ShieldAlert} label="最大回撤" note="峰谷跌幅">
              <ValueChange value={metrics.maxDrawdown} />
            </MetricTile>
            <MetricTile icon={ReceiptText} label="交易成本" note="费用 + 滑点 + 税费">
              <strong className="numeric">{formatCurrency((metrics.totalFees || 0) + (metrics.totalSlippage || 0) + (metrics.totalTaxes || 0), true)}</strong>
            </MetricTile>
            <MetricTile icon={Target} label="Sharpe" note="风险调整收益">
              <strong className="numeric">{formatNumber(metrics.sharpe, 2)}</strong>
            </MetricTile>
          </section>

          <section className="data-panel chart-panel">
            <div className="panel-heading">
              <div>
                <h2>资产曲线</h2>
                <p>{form.code} · {form.startDate} 至 {form.endDate}</p>
              </div>
              <ToneBadge label={`${trades.length} 笔交易`} tone="info" />
            </div>
            {curve.length ? (
              <div className="chart-frame chart-frame-backtest">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={curve} margin={{ top: 14, right: 12, left: 8, bottom: 2 }}>
                    <CartesianGrid stroke="#e7e9e6" strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="date" minTickGap={46} tick={{ fontSize: 11, fill: '#727872' }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: 11, fill: '#727872' }} axisLine={false} tickLine={false} width={62} tickFormatter={(value) => new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 }).format(value)} />
                    <Tooltip content={<ChartTooltip valueLabel="资产" />} />
                    <Legend iconType="plainline" wrapperStyle={{ fontSize: 12, paddingTop: 8 }} />
                    <Line type="monotone" dataKey="equity" name="策略资产" stroke="#16805b" strokeWidth={2.2} dot={false} activeDot={{ r: 3 }} />
                    {curve.some((point) => point.benchmark !== null) ? <Line type="monotone" dataKey="benchmark" name="买入持有" stroke="#7a8280" strokeWidth={1.5} strokeDasharray="5 4" dot={false} connectNulls /> : null}
                  </LineChart>
                </ResponsiveContainer>
              </div>
            ) : <EmptyState title="暂无资产曲线" detail="回测完成，但没有足够的可交易数据。" />}
          </section>

          <section className="data-panel trades-panel">
            <div className="panel-heading">
              <div>
                <h2>交易明细</h2>
                <p>按实际信号执行顺序</p>
              </div>
            </div>
            {trades.length ? (
              <div className="table-wrap">
                <table className="data-table trades-table">
                  <thead><tr><th>日期</th><th>方向</th><th>成交净值</th><th>份额</th><th>成交金额</th><th>费用</th><th>信号</th></tr></thead>
                  <tbody>
                    {trades.map((trade, index) => {
                      const side = String(trade.side || trade.type || '').toLowerCase();
                      const buy = side.includes('buy') || side.includes('subscribe') || /买|申购/.test(side);
                      const label = buy ? '买入' : side ? '卖出' : '调整';
                      return (
                        <tr key={`${trade.date || trade.tradeDate}-${index}`}>
                          <td className="numeric">{trade.date || trade.tradeDate || '--'}</td>
                          <td><ToneBadge label={label} tone={buy ? 'positive' : 'negative'} /></td>
                          <td className="numeric">{formatNumber(trade.nav ?? trade.price, 4)}</td>
                          <td className="numeric">{formatNumber(trade.shares ?? trade.units, 2)}</td>
                          <td className="numeric">{formatCurrency(trade.amount ?? trade.value)}</td>
                          <td className="numeric">{formatCurrency(trade.fee, false)}</td>
                          <td>{trade.reason || trade.signal || '--'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : <EmptyState title="区间内没有交易" detail="当前策略没有触发有效买卖信号。" />}
          </section>

          <footer className="risk-note">
            回测已计入费率、滑点、税费、仓位上限和可选止损止盈；仍未覆盖真实限购、暂停申赎与券商成交差异。历史回测不代表未来收益。
          </footer>
        </>
      ) : null}
    </div>
  );
}

