import React from 'react';
import {
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  Inbox,
  LoaderCircle,
  RefreshCw,
} from 'lucide-react';
import {
  finiteNumber,
  formatCurrency,
  formatNumber,
  formatPercent,
} from '../lib/numeric.js';

export { formatCurrency, formatNumber, formatPercent } from '../lib/numeric.js';

export function IconButton({ label, children, className = '', ...props }) {
  return (
    <button className={`icon-button ${className}`} aria-label={label} title={label} {...props}>
      {children}
    </button>
  );
}

export function LoadingState({ label = '正在同步数据' }) {
  return (
    <div className="state-panel" role="status">
      <LoaderCircle className="spin" size={22} />
      <span>{label}</span>
    </div>
  );
}

export function ErrorState({ message, onRetry }) {
  return (
    <div className="state-panel state-panel-error" role="alert">
      <AlertCircle size={22} />
      <div>
        <strong>数据加载失败</strong>
        <span>{message}</span>
      </div>
      {onRetry ? (
        <button className="button button-secondary" type="button" onClick={onRetry}>
          <RefreshCw size={15} />
          重试
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({ title = '暂无数据', detail, action }) {
  return (
    <div className="state-panel state-panel-empty">
      <Inbox size={23} />
      <div>
        <strong>{title}</strong>
        {detail ? <span>{detail}</span> : null}
      </div>
      {action}
    </div>
  );
}

export function SegmentedControl({ label, value, options, onChange, compact = false, disabled = false }) {
  return (
    <div className={`segmented ${compact ? 'segmented-compact' : ''}`} aria-label={label}>
      {options.map((option) => (
        <button
          type="button"
          className={value === option.value ? 'active' : ''}
          aria-pressed={value === option.value}
          disabled={disabled}
          key={option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function ToneBadge({ label, tone = 'neutral' }) {
  const normalized = ['positive', 'warning', 'negative', 'info'].includes(tone) ? tone : 'neutral';
  return <span className={`tone-badge tone-${normalized}`}>{label || '--'}</span>;
}

export function ValueChange({ value, suffix = '%', digits = 2, mutedZero = false }) {
  const number = finiteNumber(value);
  if (number === null) return <span className="numeric muted">--</span>;
  const state = number > 0 ? 'positive' : number < 0 ? 'negative' : mutedZero ? 'muted' : 'neutral';
  const Icon = number > 0 ? ArrowUpRight : number < 0 ? ArrowDownRight : null;
  return (
    <span className={`value-change ${state}`}>
      {Icon ? <Icon size={14} /> : null}
      <span className="numeric">{number > 0 ? '+' : ''}{number.toFixed(digits)}{suffix}</span>
    </span>
  );
}


export function normalizeTone(tone, label = '') {
  const value = String(tone || '').toLowerCase();
  const text = String(label || '');
  if (['positive', 'buy', 'strong_buy', 'bullish', 'green'].includes(value) || /买入|增持|积极/.test(text)) return 'positive';
  if (['negative', 'sell', 'strong_sell', 'bearish', 'red'].includes(value) || /卖出|减仓|谨慎/.test(text)) return 'negative';
  if (['warning', 'hold', 'neutral', 'orange'].includes(value) || /观望|持有/.test(text)) return 'warning';
  if (['info', 'blue'].includes(value)) return 'info';
  return 'neutral';
}

export function RiskBadge({ level }) {
  const labels = {
    low: '低风险',
    medium: '中风险',
    high: '高风险',
    conservative: '低风险',
    balanced: '中风险',
    aggressive: '高风险',
  };
  const normalized = String(level || '').toLowerCase();
  const tone = normalized.includes('high') || /高/.test(String(level))
    ? 'negative'
    : normalized.includes('low') || /低/.test(String(level))
      ? 'positive'
      : 'warning';
  return <ToneBadge label={labels[normalized] || level || '--'} tone={tone} />;
}

export function ChartTooltip({ active, payload, label, valueLabel = '净值', percent = false }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="chart-tooltip">
      <span>{label}</span>
      {payload.map((entry) => (
        <strong key={entry.dataKey || entry.name} style={{ color: entry.color }}>
          {entry.name || valueLabel}：{percent ? formatPercent(entry.value, 2, true) : formatNumber(entry.value, 4)}
        </strong>
      ))}
    </div>
  );
}
