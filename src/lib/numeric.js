function missing(value) {
  return value === null || value === undefined
    || (typeof value === 'string' && value.trim() === '');
}

export function finiteNumber(value) {
  if (missing(value) || (typeof value !== 'number' && typeof value !== 'string')) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function percentFromRatio(value) {
  const number = finiteNumber(value);
  return number === null ? null : number * 100;
}

export function formatNumber(value, digits = 2) {
  const number = finiteNumber(value);
  return number === null ? '--' : number.toLocaleString('zh-CN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatCurrency(value, compact = false) {
  const number = finiteNumber(value);
  if (number === null) return '--';
  return new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency: 'CNY',
    minimumFractionDigits: compact ? 0 : 2,
    maximumFractionDigits: compact ? 0 : 2,
    notation: compact ? 'compact' : 'standard',
  }).format(number);
}

export function formatPercent(value, digits = 1, signed = false) {
  const number = finiteNumber(value);
  if (number === null) return '--';
  return `${signed && number > 0 ? '+' : ''}${number.toFixed(digits)}%`;
}
