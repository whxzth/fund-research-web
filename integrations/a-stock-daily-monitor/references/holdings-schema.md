# 基金持仓输入契约

## 推荐 JSON

```json
{
  "as_of": "2026-08-03",
  "currency": "CNY",
  "total_assets": 100000,
  "cash": 20000,
  "monthly_investment_budget": 3000,
  "risk_profile": "balanced",
  "max_acceptable_drawdown_pct": 10,
  "investment_horizon_months": 36,
  "positions": [
    {
      "fund_code": "017437",
      "fund_name": "可选",
      "market_value": 10000,
      "shares": null,
      "avg_cost_nav": null,
      "holding_profit_pct": -3.2,
      "purchase_lots": [
        { "date": "2026-01-15", "amount": 5000 }
      ],
      "auto_invest": {
        "enabled": true,
        "amount": 500,
        "frequency": "monthly",
        "day": 10
      }
    }
  ]
}
```

## 校验

- `fund_code` 必须是保留前导零的六位字符串。
- 每项至少提供 `fund_code`，以及 `market_value` 或 `shares` 之一。
- `risk_profile` 只接受 `conservative`、`balanced`、`aggressive`。
- 金额、份额和净值不得为负；权重总和不得超过 100%。
- 默认最多分析 50 条持仓，重复代码按账户或购买批次保留，不擅自合并成本。
- `as_of` 晚于当前日期、关键金额矛盾或价格过期时，先返回校验问题。

## 缺失字段的处理

- 没有成本：不生成精确盈亏止损结论。
- 没有购买批次：不判断短期赎回费和持有期优惠。
- 只有代码：按观察清单输出，不生成具体交易金额或目标份额。
- 没有现金或总资产：只给相对仓位区间，不给总仓位精确值。
- 没有底层持仓披露：仅按基金名称、类型和可核验的主题代理映射，并明确低置信度。

## 建议字段

每只基金输出：代码和名称、数据日期、当前权重、建议动作、目标区间、分批幅度、触发条件、失效条件、依据、费用与申赎待核项、置信度和复核日期。

建议分类为：止损/减仓、加仓、转换/同类优化、小额持仓整理、定投调整、观察。所有分类都允许为空。