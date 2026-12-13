# 星悦夕 · 基金与股票复盘

基金持仓工具保留在原来的 `index.html`，Cloudflare 版通过 `/portfolio.html` 打开。持仓保存在浏览器本地，不进入行情复盘 API、模型或数据库。换域名时，请先在旧站导出持仓，再在新站导入。

新首页使用公开的公募基金单位净值及 A 股前复权收盘数据，显示行情日期、来源与趋势指标。前复权价格不是历史成交价，基金单位净值不是盘中估值或申赎成交确定价格。样本不足或数据过期时不生成价格区间；压力情景和观测区间依据历史计算，未做收益回测，不是最佳买卖点或个性化投资建议。

- 只使用公开免登录资讯，区分新闻标题、评论标题和检索链接。评论仅为情绪/观点，不是经核实的事实。微信公众号未获公开/许可内容时仅提供检索入口，不声称读到全文。
- 规则复盘不需 AI；Workers AI 启用后，以结构化摘要使用可见公开资讯标题和数据。价格、区间和日期由行情及独立规则生成，模型不决定。每个标的一天最多一次，全站每天最多 12 次；额度满或模型未返回合格内容时会显示规则版。
- 配置 D1 后，上海时区工作日 21:15 自动生成预选标的复盘。申请发送到 Cloudflare 的只有公开标的及公开标题，不含个体持仓、成本、交易或账户数据。D1 只保存生成的市场结论和额度，无用户账户。
- 参考附件中均线趋势与前期区间突破的概念独立实现。不使用压缩包中的授权模块、二进制或未知第三方代码；没有把收盘序列的波动冒充 OHLC 的 ATR。

## 验证

```bash
npm ci
npm test
npm run build
npx wrangler dev --local
```

本地规则模式合格样例：基金 `110022`、A 股 `600519`。行情依赖公共源；成功时核对日期、单位及原始链接，无法获取时输出可见错误，不用演示数据填充。AI 在没有绑定时不会伪造摘要。

## Cloudflare 部署

本项目只配置 `fund.2020109.xyz`，不改变主域或已有的 TVBox 域名。使用持有该域名的 Cloudflare 账户，遵守 Workers AI 与 D1 的用量限制，不需要开通付费方案。

```bash
npx wrangler whoami
npx wrangler d1 create jjzs-market-review
node scripts/configure-deploy.mjs <刚创建或已核实的数据库UUID>
npx wrangler d1 migrations apply jjzs-market-review --remote --config deploy.local.json
npm run build
npx wrangler deploy --config deploy.local.json
```

如果数据库已存在，使用已核实的现有 ID，不重复建库。只部署规则模式可用默认配置；必须使用上面的 D1 配置才能开放 AI。上线后核对首页、`/api/health`、基金和股票报告，并核查新闻链路及 AI 实际返回。原持仓数据不会自动迁移到新域名。
