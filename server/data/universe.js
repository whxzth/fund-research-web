// A deliberately small, diversified research universe. It keeps the default
// screener responsive and is not presented as an investment recommendation.
export const DEFAULT_FUND_UNIVERSE = Object.freeze([
  { code: '000001', name: '华夏成长混合', category: '混合型', riskLevel: 'high' },
  { code: '000248', name: '汇添富中证主要消费ETF联接A', category: '指数型', riskLevel: 'high' },
  { code: '000478', name: '建信中证500指数增强A', category: '指数增强', riskLevel: 'high' },
  { code: '001051', name: '华夏上证50ETF联接A', category: '指数型', riskLevel: 'medium' },
  { code: '001632', name: '天弘中证食品饮料ETF联接A', category: '指数型', riskLevel: 'high' },
  { code: '003095', name: '中欧医疗健康混合A', category: '混合型', riskLevel: 'high' },
  { code: '005827', name: '易方达蓝筹精选混合', category: '混合型', riskLevel: 'high' },
  { code: '159915', name: '易方达创业板ETF', category: 'ETF', riskLevel: 'high' },
  { code: '007301', name: '国联安中证全指半导体ETF联接A', category: '指数型', riskLevel: 'high' },
  { code: '008087', name: '华夏中证5G通信主题ETF联接A', category: '指数型', riskLevel: 'high' },
  { code: '110003', name: '易方达上证50增强A', category: '指数增强', riskLevel: 'medium' },
  { code: '110022', name: '易方达消费行业股票', category: '股票型', riskLevel: 'high' },
  { code: '161725', name: '招商中证白酒指数A', category: '指数型', riskLevel: 'high' },
  { code: '260108', name: '景顺长城新兴成长混合A', category: '混合型', riskLevel: 'high' },
  { code: '510300', name: '华泰柏瑞沪深300ETF', category: 'ETF', riskLevel: 'medium' },
  { code: '519736', name: '交银新成长混合', category: '混合型', riskLevel: 'high' },
]);

export const universeByCode = new Map(DEFAULT_FUND_UNIVERSE.map((fund) => [fund.code, fund]));

