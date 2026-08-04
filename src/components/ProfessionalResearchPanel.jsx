import React from 'react';
import {
  BarChart3,
  CircleAlert,
  GitCompareArrows,
  Layers3,
  ShieldCheck,
} from 'lucide-react';
import { ToneBadge, formatNumber } from './Common.jsx';

const STATUS_LABELS = {
  ready: '可用',
  partial: '部分可用',
  stale: '已过期',
  unavailable: '不可用',
  degraded: '已降级',
};

const REGIME_LABELS = {
  up_low_vol: '上涨 / 低波动',
  up_high_vol: '上涨 / 高波动',
  range_bound: '区间震荡',
  down_low_vol: '下跌 / 低波动',
  down_high_vol: '下跌 / 高波动',
  uncertain: '状态不确定',
  unavailable: '无法识别',
};

const ACTION_LABELS = {
  accumulate: '分批买入候选',
  buy: '买入候选',
  hold: '持有 / 观察',
  reduce: '减仓候选',
  sell: '卖出候选',
  wait: '暂停操作',
};

const HORIZON_LABELS = {
  5: '超短线',
  20: '短线',
  60: '中线',
  252: '长线',
};

function metricValue(metric, { percent = false, digits = 2 } = {}) {
  const value = Number(metric?.value);
  if (!Number.isFinite(value)) return '--';
  return percent ? (value * 100).toFixed(digits) + '%' : formatNumber(value, digits);
}

function statusTone(status) {
  if (status === 'ready') return 'positive';
  if (status === 'unavailable' || status === 'stale') return 'negative';
  return 'warning';
}

function actionTone(action) {
  if (action === 'accumulate' || action === 'buy') return 'positive';
  if (action === 'reduce' || action === 'sell') return 'negative';
  return 'warning';
}

function probability(value) {
  const number = Number(value);
  return Number.isFinite(number) ? (number * 100).toFixed(1) + '%' : '--';
}

export default function ProfessionalResearchPanel({ analysis }) {
  const professional = analysis?.professionalMetrics;
  const regime = analysis?.marketRegime;
  const governance = analysis?.governedSignals;
  const trace = analysis?.trace;
  if (!professional && !regime && !governance) return null;

  const relative = professional?.benchmarkRelative || {};
  const decisions = Array.isArray(governance?.decisions) ? governance.decisions : [];
  const warnings = [...(trace?.warnings || []), ...(professional?.warnings || [])].filter(Boolean);
  const limitations = [...(trace?.limitations || []), ...(professional?.limitations || [])].filter(Boolean);
  const disclosureStatus = analysis?.disclosureStatus || 'unavailable';

  return (
    <section className="data-panel professional-research-panel" data-testid="professional-research-panel">
      <div className="panel-heading">
        <div>
          <h2>专业研究与条件信号</h2>
          <p>收益、风险、基准、市场状态与四周期决策采用独立口径</p>
        </div>
        <BarChart3 size={19} />
      </div>

      <div className="professional-status-strip">
        <span><small>专业指标</small><ToneBadge label={STATUS_LABELS[professional?.status] || '--'} tone={statusTone(professional?.status)} /></span>
        <span><small>市场状态</small><strong>{REGIME_LABELS[regime?.regime] || '--'}</strong></span>
        <span><small>状态置信度</small><strong className="numeric">{probability(regime?.confidence)}</strong></span>
        <span><small>持仓披露</small><ToneBadge label={STATUS_LABELS[disclosureStatus] || disclosureStatus} tone={statusTone(disclosureStatus)} /></span>
        <span><small>数据截至</small><strong className="numeric">{trace?.asOf || analysis?.asOf || '--'}</strong></span>
      </div>

      <div className="professional-metric-grid">
        <article><span>年化收益</span><strong className="numeric">{metricValue(professional?.annualizedReturn, { percent: true })}</strong><small>{professional?.annualizedReturn?.method || '复合年化'}</small></article>
        <article><span>年化波动率</span><strong className="numeric">{metricValue(professional?.risk?.volatility, { percent: true })}</strong><small>样本 {professional?.risk?.volatility?.sampleSize ?? 0}</small></article>
        <article><span>Sharpe</span><strong className="numeric">{metricValue(professional?.riskAdjusted?.sharpe)}</strong><small>{professional?.methodology?.riskFreeRate?.source || '无风险利率未标注'}</small></article>
        <article><span>Sortino</span><strong className="numeric">{metricValue(professional?.riskAdjusted?.sortino)}</strong><small>下行偏差口径</small></article>
        <article><span>Calmar</span><strong className="numeric">{metricValue(professional?.riskAdjusted?.calmar)}</strong><small>年化收益 / 最大回撤</small></article>
        <article><span>最大回撤</span><strong className="numeric">{metricValue(professional?.risk?.maximumDrawdown, { percent: true })}</strong><small>峰值至谷值</small></article>
      </div>

      <div className="professional-subsections">
        <div className="professional-relative">
          <div className="professional-subheading"><GitCompareArrows size={16} /><span>基准相对指标</span><ToneBadge label={STATUS_LABELS[relative.status] || '不可用'} tone={statusTone(relative.status)} /></div>
          {relative.status === 'ready' ? (
            <dl>
              <div><dt>Alpha</dt><dd>{metricValue(relative.alpha, { percent: true })}</dd></div>
              <div><dt>Beta</dt><dd>{metricValue(relative.beta)}</dd></div>
              <div><dt>相关性</dt><dd>{metricValue(relative.correlation)}</dd></div>
              <div><dt>跟踪误差</dt><dd>{metricValue(relative.trackingError, { percent: true })}</dd></div>
              <div><dt>信息比率</dt><dd>{metricValue(relative.informationRatio)}</dd></div>
              <div><dt>超额胜率</dt><dd>{metricValue(relative.excessWinRate, { percent: true })}</dd></div>
            </dl>
          ) : <p>未提供可重叠的明确基准时，不计算 Alpha、Beta、跟踪误差和信息比率。</p>}
        </div>

        <div className="professional-regime">
          <div className="professional-subheading"><Layers3 size={16} /><span>市场状态</span><ToneBadge label={STATUS_LABELS[regime?.status] || '--'} tone={statusTone(regime?.status)} /></div>
          <dl>
            <div><dt>区间收益</dt><dd>{probability(regime?.features?.horizonReturn)}</dd></div>
            <div><dt>近期收益</dt><dd>{probability(regime?.features?.recentReturn)}</dd></div>
            <div><dt>年化波动</dt><dd>{probability(regime?.features?.annualizedVolatility)}</dd></div>
            <div><dt>样本数</dt><dd>{regime?.sampleSize ?? '--'}</dd></div>
          </dl>
          <p>市场状态只描述当前环境，不等同于未来收益预测。</p>
        </div>
      </div>

      <div className="governed-signal-grid" aria-label="四周期条件信号">
        {decisions.map((decision) => (
          <article key={decision.horizon} className={'governed-signal governed-' + decision.action}>
            <header>
              <div><strong>{HORIZON_LABELS[decision.horizon] || String(decision.horizon) + '日'}</strong><small className="numeric">{decision.horizon} 个交易日</small></div>
              <ToneBadge label={ACTION_LABELS[decision.action] || decision.action} tone={actionTone(decision.action)} />
            </header>
            <dl>
              <div><dt>事件概率</dt><dd>{probability(decision.eventProbability)}</dd></div>
              <div><dt>模型置信度</dt><dd>{probability(decision.confidence)}</dd></div>
              <div><dt>数据完整度</dt><dd>{probability(decision.dataCompleteness)}</dd></div>
              <div><dt>模型分歧</dt><dd>{probability(decision.modelDisagreement?.value)}</dd></div>
            </dl>
            <p>{decision.reasonCodes?.join(' / ') || '等待有效条件'}</p>
            <small>失效：{decision.invalidation || '新数据或条件变化'}</small>
          </article>
        ))}
      </div>

      <div className="professional-trace">
        <div><ShieldCheck size={16} /><span>计算 {trace?.calculationVersion || '--'} · 模型 {trace?.modelVersion || '--'} · 规则 {trace?.ruleVersion || '--'}</span></div>
        <div><CircleAlert size={16} /><span>{warnings.slice(0, 3).join('；') || '暂无额外警告'}{limitations.length ? '；限制：' + limitations.slice(0, 2).join('；') : ''}</span></div>
      </div>
    </section>
  );
}
