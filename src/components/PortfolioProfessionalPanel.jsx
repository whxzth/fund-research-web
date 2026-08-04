import React from 'react';
import {
  ChartPie,
  CircleAlert,
  Gauge,
  Layers3,
  RefreshCw,
  Scale,
} from 'lucide-react';
import { EmptyState, ToneBadge, formatCurrency } from './Common.jsx';

const DIMENSION_LABELS = {
  assets: '资产',
  industries: '行业',
  regions: '地域',
  styles: '风格',
};

function pct(value, digits = 1) {
  const number = Number(value);
  return Number.isFinite(number) ? (number * 100).toFixed(digits) + '%' : '--';
}

function statusTone(status) {
  if (status === 'ready') return 'positive';
  if (status === 'unavailable') return 'negative';
  return 'warning';
}

function statusLabel(status) {
  return { ready: '可用', partial: '部分覆盖', unavailable: '不可用', degraded: '已降级' }[status] || '--';
}

export default function PortfolioProfessionalPanel({ report, loading, error }) {
  if (!report) {
    return (
      <section className="data-panel portfolio-professional-panel" data-testid="portfolio-professional-panel">
        <div className="panel-heading">
          <div><h2>专业组合分析</h2><p>暴露、穿透、贡献、压力与再平衡候选</p></div>
          <span className="panel-heading-icon" aria-hidden="true">
            {loading ? <RefreshCw className="spin" size={18} /> : <ChartPie size={18} />}
          </span>
        </div>
        <EmptyState
          title={loading ? '正在计算专业组合指标' : '专业组合数据不可用'}
          detail={error || '需要至少一项有效持仓；披露缺失时会降级，不会补造持仓。'}
        />
      </section>
    );
  }

  const exposureEntries = Object.entries(report.exposures || {});
  const hidden = report.holdingsDisclosure?.hiddenConcentration;
  const contributions = report.contributions?.rows || [];
  const scenarios = report.stress?.scenarios || [];
  const optimization = report.optimization || {};

  return (
    <section className="data-panel portfolio-professional-panel" data-testid="portfolio-professional-panel">
      <div className="panel-heading">
        <div>
          <h2>专业组合分析</h2>
          <p>暴露、穿透、贡献、压力情景与约束后再平衡候选</p>
        </div>
        <ToneBadge label={statusLabel(report.dataStatus)} tone={statusTone(report.dataStatus)} />
      </div>

      <div className="portfolio-professional-summary">
        <span><small>数据截至</small><strong className="numeric">{report.asOf || '--'}</strong></span>
        <span><small>生成时间</small><strong className="numeric">{report.trace?.generatedAt ? new Date(report.trace.generatedAt).toLocaleString('zh-CN', { hour12: false }) : '--'}</strong></span>
        <span><small>组合总值</small><strong className="numeric">{formatCurrency(report.portfolio?.totalValue)}</strong></span>
        <span><small>披露穿透覆盖</small><strong className="numeric">{pct(report.holdingsDisclosure?.coverageRatio)}</strong></span>
        <span><small>未知底层权重</small><strong className="numeric">{pct(hidden?.unknownWeight)}</strong></span>
      </div>

      <div className="portfolio-exposure-grid">
        {exposureEntries.map(([key, section]) => (
          <article key={key}>
            <header><span>{DIMENSION_LABELS[key] || key}暴露</span><ToneBadge label={statusLabel(section.dataStatus)} tone={statusTone(section.dataStatus)} /></header>
            <div className="exposure-coverage"><span>覆盖率</span><strong className="numeric">{pct(section.coverageRatio)}</strong></div>
            <div className="exposure-list">
              {(section.items || []).slice(0, 5).map((item) => (
                <span key={item.label}><b>{item.label}</b><i><em style={{ width: pct(item.weight) }} /></i><strong className="numeric">{pct(item.weight)}</strong></span>
              ))}
              {!section.items?.length ? <small>无可验证披露，不推断该维度。</small> : null}
            </div>
          </article>
        ))}
      </div>

      <div className="portfolio-professional-sections">
        <div>
          <div className="professional-subheading"><Layers3 size={16} /><span>隐性集中与底层重合</span><ToneBadge label={statusLabel(report.holdingsDisclosure?.dataStatus)} tone={statusTone(report.holdingsDisclosure?.dataStatus)} /></div>
          <dl className="portfolio-professional-dl">
            <div><dt>底层 Top 1</dt><dd>{pct(hidden?.top1Weight)}</dd></div>
            <div><dt>底层 Top 5</dt><dd>{pct(hidden?.top5Weight)}</dd></div>
            <div><dt>未知权重</dt><dd>{pct(hidden?.unknownWeight)}</dd></div>
            <div><dt>报告期数量</dt><dd>{report.holdingsDisclosure?.reportDates?.length ?? 0}</dd></div>
          </dl>
          <div className="professional-row-list">
            {(hidden?.items || []).slice(0, 5).map((item) => <span key={item.securityId}><b>{item.securityId}</b><strong className="numeric">{pct(item.weight)}</strong></span>)}
            {!hidden?.items?.length ? <small>未发现可验证的超阈值底层集中，或披露数据不足。</small> : null}
          </div>
        </div>

        <div>
          <div className="professional-subheading"><Gauge size={16} /><span>收益与风险贡献</span><ToneBadge label={statusLabel(report.contributions?.dataStatus)} tone={statusTone(report.contributions?.dataStatus)} /></div>
          <div className="professional-row-list">
            {contributions.map((item) => (
              <span key={item.code}>
                <b>{item.name || item.code}<small className="numeric">{item.code}</small></b>
                <em>收益 {pct(item.returnContribution)} · 风险 {pct(item.volatilityContribution)}</em>
              </span>
            ))}
            {!contributions.length ? <small>持仓历史风险或收益数据不足。</small> : null}
          </div>
        </div>
      </div>

      <div className="portfolio-professional-sections">
        <div>
          <div className="professional-subheading"><CircleAlert size={16} /><span>压力情景</span><ToneBadge label={statusLabel(report.stress?.dataStatus)} tone={statusTone(report.stress?.dataStatus)} /></div>
          <div className="professional-row-list">
            {scenarios.map((scenario) => (
              <span key={scenario.id}>
                <b>{scenario.label || scenario.id}<small>覆盖 {pct(scenario.coveredWeight)}</small></b>
                <strong className={Number(scenario.change) < 0 ? 'numeric negative' : 'numeric positive'}>{formatCurrency(scenario.change, true)}</strong>
              </span>
            ))}
            {!scenarios.length ? <small>未提供压力情景，不生成虚构结果。</small> : null}
          </div>
        </div>

        <div>
          <div className="professional-subheading"><Scale size={16} /><span>再平衡候选</span><ToneBadge label={statusLabel(optimization.dataStatus)} tone={statusTone(optimization.dataStatus)} /></div>
          <div className="professional-row-list">
            {(optimization.trades || []).map((trade) => (
              <span key={trade.code}>
                <b>{trade.code}<small>{trade.action === 'buy' ? '模拟增加' : '模拟减少'} · 目标 {pct(trade.targetWeight)}</small></b>
                <strong className="numeric">{formatCurrency(trade.grossValue, true)}</strong>
              </span>
            ))}
            {!optimization.trades?.length ? <small>{optimization.feasible === false ? '约束不可行，已拒绝输出交易候选。' : '目标权重或费用数据不足，当前仅观察。'}</small> : null}
          </div>
          <p className="portfolio-confirmation-note">所有再平衡结果仅为模拟候选，必须由用户明确确认；系统不连接券商，也不执行真实下单。</p>
        </div>
      </div>

      <div className="professional-trace portfolio-professional-trace">
        <div><CircleAlert size={16} /><span>{(report.warnings || []).slice(0, 4).join('；') || '暂无额外警告'}</span></div>
        <div><CircleAlert size={16} /><span>限制：{(report.limitations || []).slice(0, 4).join('；') || '已按可用数据计算'}</span></div>
      </div>
    </section>
  );
}
