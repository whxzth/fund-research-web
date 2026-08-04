# NEXT isolated copy (port 4312)

This directory is an isolated copy of the original project. It runs at http://127.0.0.1:4312/. The original project and http://127.0.0.1:4310/ are not modified by this copy.

# 净值研究室

个人基金研究 Web，聚焦基金筛选、走势预测、四周期买卖计划、无前视回测和本地模拟持仓。

## 快速启动

运行环境：Node.js 22.12 或更高版本。首次运行需要联网安装依赖并访问公开基金数据接口。

开发模式：

```powershell
npm install
npm run dev
```

生产模式：

```powershell
npm install
npm run build
npm start
```

浏览器访问 `http://127.0.0.1:4312/`。也可以双击 `start-local.cmd`：脚本会复用已经正常运行的实例，或自动构建并启动服务，服务就绪后打开浏览器。若端口被其他程序占用，请先结束该程序或手动设置 `PORT`。

## 主要功能

- 市场筛选：按风险偏好、交易日窗口和多个基金代码筛选；代码支持逗号、中文逗号、空格和换行分隔，并自动去重。
- 基金分析：查看净值走势、指标、风险证据和 5/20/60/252 四周期及自定义交易日预测。每次生成的预测会登记到账本，后续净值到期后自动结算方向命中率、Brier 分数和误差。
- 买卖决策：一次输入多个六位基金代码，分别给出超短线、短线、中线、长线的买入、持有、减仓或卖出计划，并受共同现金预算和仓位上限约束。
- 模拟持仓：维护持仓、自选、计划、提醒、交易流水，支持导入、导出、导入前自动备份和备份恢复。
- 每日监控：整合政策、美股联动、市场状态和持仓建议；默认在本地服务运行期间于周一至周五 08:30（Asia/Shanghai）自动执行，可调整开关和时间，并保留最近 90 个日报日期。手动打开页面不会占用自动任务；部分可用、来源不可用或执行失败时，当日最多尝试 4 次，按 5/15/45 分钟退避。数据缺失会明确显示原因，不用占位价格。
- 数据采集：接入 FundCrawler 的 CSV、试爬、全量爬取、断点续爬、原结果同步和稳健仓/收益仓候选池。

## 数据、缓存与安全

- 基金净值和搜索优先读取东方财富公开数据；本地缓存带 TTL，并持久化到 SQLite，数据过期或上游失败会标记为 `stale` 或 `degraded`。
- FundCrawler 只补充费率、经理、规模和长期风险收益字段，不覆盖预测模型使用的日频净值序列；爬虫结果会校验字段、行数和更新时间。
- 组合、计划、提醒、流水、审计、预测账本、自动监控设置和日报历史保存在 `server/data/fund-research.sqlite`。数据库文件、WAL 文件和测试数据库已排除在版本发布之外。
- 服务只绑定 `127.0.0.1`，敏感接口使用进程级本地会话令牌、来源校验、ETag 乐观并发控制和请求限流。提醒是网站打开时检查的站内提醒，不承诺关闭浏览器后的后台推送。

## 数据与模型边界

预测使用历史状态类比和技术特征，包括动量、均线、RSI、波动率、回撤和 MACD。模型只使用信号日期以前可获得的数据，并通过滚动走查报告方向准确率、误差和区间覆盖率。回测信号在下一交易日净值执行并计入费率；XIRR 与时间加权收益分别呈现现金流和策略表现。

本项目是个人研究与模拟工具，不构成投资建议、收益承诺或自动交易指令。公开数据接口没有稳定性或授权承诺；正式发布前应接入有授权的数据源并完成适用地区的合规审查。

## 主要目录

```text
server/               数据适配、指标、预测、信号、组合存储和 API
src/components/       市场筛选、基金分析、买卖决策、策略回测、采集和模拟持仓
test/                 数据解析、分析内核、API、缓存和 PWA 测试
scripts/              本机 Edge/Chrome 浏览器烟测
integrations/         FundCrawler 源码、测试、文档、桥接和 CSV 数据
```

本地服务启动后，可重复执行桌面与手机端七页浏览器验收：

```powershell
npm run smoke
```

脚本默认使用本机 Edge/Chrome 和 `http://127.0.0.1:4312/`；可通过 `BROWSER_PATH`、`SMOKE_URL` 覆盖。

## FundCrawler 数据采集

项目已完整收录 `integrations/FundCrawler-Release/`，并通过“数据采集”页面接入：

- `TT_BASIC`：基金概况、经理、费率和净值。
- `TT_STANDARD`：基础数据加近三年标准差、夏普比率。
- `TT_MS_FULL`：增加晨星五年/十年回报、标准差、夏普、Alpha、Beta 和 R 平方。
- 支持试爬、全量爬取、断点续爬、错误重爬、原结果同步、CSV 浏览，以及稳健仓/收益仓候选池。

Python 运行依赖：

```powershell
py -3 -m pip install -r integrations/FundCrawler-Release/requirements.txt
```

爬虫测试依赖及测试命令：

```powershell
py -3 -m pip install -r integrations/FundCrawler-Release/requirements-dev.txt
py -3 -m pytest integrations/FundCrawler-Release/tests -q
```

## V2.0 交付报告

完整的已完成、部分完成、未实施、测试和限制说明见 [docs/V2_DELIVERY_REPORT.md](docs/V2_DELIVERY_REPORT.md)。

开源参考、直接依赖和未采用方案见 [OPEN_SOURCE.md](OPEN_SOURCE.md)。
