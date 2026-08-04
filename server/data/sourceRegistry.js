import { getDataSourceHealth } from './eastmoney.js';
import { getCrawlerStatus } from '../integrations/fundCrawler.js';

function publicCrawlerHealth(crawler) {
  return {
    installed: Boolean(crawler.installed),
    resultExists: Boolean(crawler.resultExists),
    schemaValid: Boolean(crawler.schemaValid),
    rowCount: Number(crawler.rowCount || 0),
    columnCount: Array.isArray(crawler.columns) ? crawler.columns.length : 0,
    ageDays: crawler.ageDays ?? null,
    lastModified: crawler.lastModified || null,
    status: crawler.status || 'unknown',
    job: crawler.job ? {
      status: crawler.job.status || 'running',
      startedAt: crawler.job.startedAt || null,
      finishedAt: crawler.job.finishedAt || null,
    } : null,
  };
}

export function getSourceCatalog() {
  const remote = getDataSourceHealth();
  const crawler = getCrawlerStatus();
  const crawlerHealth = publicCrawlerHealth(crawler);
  return {
    generatedAt: new Date().toISOString(),
    sources: [
      {
        id: remote.source.id,
        label: remote.source.label,
        kind: 'remote_public',
        roles: ['nav_history', 'fund_metadata', 'etf_price_history', 'search'],
        independentFrom: [],
        licensed: remote.source.licensed,
        status: remote.status,
        health: {
          status: remote.status,
          checkedAt: remote.checkedAt,
          requests: remote.requests,
          failures: remote.failures,
          failureRate: remote.failureRate,
          lastSuccessAt: remote.lastSuccessAt,
          lastFailureAt: remote.lastFailureAt,
          caches: remote.caches,
        },
        limitation: '公开网页接口，不能替代基金合同、销售平台或官方公告。',
      },
      {
        id: 'fundcrawler-local-csv',
        label: '本地 FundCrawler 结果',
        kind: 'local_import',
        roles: ['slow_metadata', 'fee_profile', 'manager_profile', 'candidate_screening'],
        independentFrom: [],
        correlatedWith: ['eastmoney-public'],
        licensed: null,
        status: crawlerHealth.status,
        health: crawlerHealth,
        limitation: '与天天基金数据存在同源相关性，只作为慢变元数据和候选池补充，不作为独立日频净值来源。',
      },
      {
        id: 'official-manual-verification',
        label: '基金管理人/销售平台官方页面',
        kind: 'manual_verification',
        roles: ['subscription_rules', 'redemption_rules', 'cutoff_time', 'fee_confirmation', 'official_benchmark'],
        independentFrom: ['eastmoney-public', 'fundcrawler-local-csv'],
        licensed: null,
        status: 'manual_required',
        health: null,
        limitation: '实际提交交易前必须人工核对申赎规则、费用、到账日和公告；系统不会伪造缺失信息。',
      },
    ],
  };
}