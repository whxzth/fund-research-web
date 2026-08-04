export const RESEARCH_CONTRACT_VERSION = '2.0.0';
export const CALCULATION_VERSION = 'professional-metrics-v2';
export const MODEL_VERSION = 'analog-v2-calibrated';
export const RULE_VERSION = 'conditional-signal-v2';
export const SOURCE_POLICY_VERSION = 'source-policy-v2';

const STATUS_ORDER = ['ready', 'partial', 'stale', 'unavailable', 'unknown'];

function unique(values = []) {
  return [...new Set(values.filter(Boolean).map((value) => String(value)))];
}

function normalizeStatus(value) {
  const status = String(value || 'unknown').toLowerCase();
  return STATUS_ORDER.includes(status) ? status : 'unknown';
}

export function mergeDataStatus(statuses = []) {
  const normalized = statuses.map(normalizeStatus).filter((status) => status !== 'unknown');
  if (!normalized.length) return 'unknown';
  if (normalized.includes('unavailable')) return normalized.some((status) => status === 'ready' || status === 'partial') ? 'partial' : 'unavailable';
  if (normalized.includes('stale')) return 'stale';
  if (normalized.includes('partial')) return 'partial';
  return 'ready';
}

export function buildResearchTrace({
  asOf = null,
  generatedAt = new Date().toISOString(),
  dataStatus = 'unknown',
  sourceRefs = [],
  warnings = [],
  limitations = [],
  calculationVersion = CALCULATION_VERSION,
  modelVersion = MODEL_VERSION,
  ruleVersion = RULE_VERSION,
  inputVersion = null,
  statuses = {},
} = {}) {
  const normalizedSources = (Array.isArray(sourceRefs) ? sourceRefs : [sourceRefs])
    .filter(Boolean)
    .map((source) => typeof source === 'string'
      ? { id: source }
      : {
          id: source.id || source.name || source.url || 'unknown',
          name: source.name || null,
          url: source.url || null,
          asOf: source.asOf || source.date || null,
          fetchedAt: source.fetchedAt || null,
          licensed: source.licensed === undefined ? null : Boolean(source.licensed),
        });
  return {
    contractVersion: RESEARCH_CONTRACT_VERSION,
    asOf,
    generatedAt,
    dataStatus: normalizeStatus(dataStatus),
    sourceRefs: normalizedSources,
    calculationVersion,
    modelVersion,
    ruleVersion,
    sourcePolicyVersion: SOURCE_POLICY_VERSION,
    inputVersion,
    statuses,
    warnings: unique(warnings),
    limitations: unique(limitations),
  };
}

export function unavailableSection(reason, {
  asOf = null,
  generatedAt = new Date().toISOString(),
  warnings = [],
  limitations = [],
  sourceRefs = [],
  method = null,
} = {}) {
  const message = String(reason || 'data-unavailable');
  return {
    status: 'unavailable',
    dataStatus: 'unavailable',
    asOf,
    generatedAt,
    method,
    reason: message,
    warnings: unique(warnings),
    limitations: unique([message, ...limitations]),
    trace: buildResearchTrace({
      asOf,
      generatedAt,
      dataStatus: 'unavailable',
      sourceRefs,
      warnings,
      limitations: [message, ...limitations],
    }),
  };
}

