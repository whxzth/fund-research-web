export const TRADING_DAYS = 252;

export const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));

export function round(value, digits = 6) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function mean(values) {
  const valid = values.filter(Number.isFinite);
  return valid.length ? valid.reduce((sum, value) => sum + value, 0) / valid.length : null;
}

export function standardDeviation(values, sample = true) {
  const valid = values.filter(Number.isFinite);
  const divisor = valid.length - (sample ? 1 : 0);
  if (divisor <= 0) return null;
  const average = mean(valid);
  return Math.sqrt(valid.reduce((sum, value) => sum + (value - average) ** 2, 0) / divisor);
}

export function quantile(values, probability) {
  const valid = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!valid.length) return null;
  const position = clamp(probability, 0, 1) * (valid.length - 1);
  const lower = Math.floor(position);
  const fraction = position - lower;
  return valid[lower + 1] === undefined
    ? valid[lower]
    : valid[lower] + fraction * (valid[lower + 1] - valid[lower]);
}

export function weightedQuantile(pairs, probability) {
  const sorted = pairs
    .filter((item) => Number.isFinite(item.value) && Number.isFinite(item.weight) && item.weight > 0)
    .sort((a, b) => a.value - b.value);
  const total = sorted.reduce((sum, item) => sum + item.weight, 0);
  if (!total) return null;
  const target = clamp(probability, 0, 1) * total;
  let cumulative = 0;
  for (const item of sorted) {
    cumulative += item.weight;
    if (cumulative >= target) return item.value;
  }
  return sorted.at(-1).value;
}

export function simpleReturn(start, end) {
  return Number.isFinite(start) && start > 0 && Number.isFinite(end) ? end / start - 1 : null;
}

export function yearsBetween(startDate, endDate) {
  const milliseconds = new Date(`${endDate}T00:00:00Z`) - new Date(`${startDate}T00:00:00Z`);
  return milliseconds > 0 ? milliseconds / (365.2425 * 86_400_000) : 0;
}

export function toPublicNumbers(value) {
  if (Array.isArray(value)) return value.map(toPublicNumbers);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toPublicNumbers(item)]));
  }
  return typeof value === 'number' ? round(value) : value;
}

