import { getCrawlerFundRecord } from '../integrations/fundCrawler.js';
import { analyzeFund as baseAnalyzeFund } from './analysis.js';

// Public API entry point. Forecasts are already walk-forward calibrated in analysis.js.
// When a crawler CSV is available, its slow-changing profile fields are attached
// without replacing the daily NAV series used by the forecasting model.
export async function analyzeFund(code, riskProfile = 'balanced', options = {}) {
  const analysis = await baseAnalyzeFund(code, riskProfile, options);
  const crawlerData = getCrawlerFundRecord(code);
  return crawlerData ? { ...analysis, crawlerData } : analysis;
}
