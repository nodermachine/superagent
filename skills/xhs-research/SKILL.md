---
name: xhs-research
description: 用无头浏览器抓小红书笔记(流量对标/爆款选题/博主数据)。**当主人说"查小红书西安汉服妆造笔记有多少"、"抓小红书爆款选题"、"看某博主数据"时触发**。⚠️ 小红书封号风险高，本 skill 内置防封：持久化登录态、随机延迟 15-25 秒、模拟滚动、风控即停、单次硬上限 8 请求。绝不批量爬取。
---

# xhs-research — 小红书抓取（防封号优先）

## 触发判断

主人常见说法：
- "查小红书 X 笔记有多少篇"
- "抓小红书 X 的爆款选题"
- "看某博主的粉丝/报价"
- 做开店/冷启动规划需要流量对标

## ⚠️ 防封号纪律（必读）

小红书对爬虫极敏感，封号不可逆。本 skill 强制遵守：

1. **登录态隔离**：profile 存 `.cache/xhs-profile/`，与点评、与日常账号分开。**用小号登录**，不要用主人主力号。
2. **极低频**：每次请求间随机 sleep 15-25 秒，单次运行硬上限 8 个请求，超过自动停。
3. **模拟真人**：每页访问后随机滚动 2-3 次，模拟阅读停留。
4. **风控即停**：检测到"操作频繁""滑动验证""登录失效"立即终止本次运行，不重试。
5. **不批量**：只抓关键样本（搜索前 20 条、指定笔记），不做全量翻页爬取。
6. **间隔会话**：两次运行之间至少隔 30 分钟，别连跑。
7. **不用 API**：只走 web 端页面访问，不调用需要 x-s 签名的 API（绕不开签名，硬调必封）。
8. **🚨 警告历史（血泪）**：曾因 `browse` 模式连续点击多张卡片翻详情触发风控警告（"操作频繁"），险些封号。**禁用批量翻详情**——`browse` 默认只抓 1 条、上限 3 条，且单 session 内至多调用 1 次。需要多条笔记正文请改用 `note` 逐条 URL 抓取（单请求、低风险），不要用 `browse` 批量点。

## 前置：登录态(只做一次，用小号!)

```bash
node .claude/skills/xhs-research/helpers/xhs.mjs login
```

弹出有头浏览器，**用小号**扫码登录，登录态存 `.cache/xhs-profile/`。登录态约 1-2 周过期，抓到 `blocked:true` 重跑 login。

## 三种抓法

```bash
# 1. 搜笔记：返回标题/作者/点赞数/链接 JSON（前 20 条）
node .claude/skills/xhs-research/helpers/xhs.mjs search "西安汉服妆造"

# 2. 单条笔记：标题/正文/点赞/收藏/评论数
node .claude/skills/xhs-research/helpers/xhs.mjs note "https://www.xiaohongshu.com/explore/xxxxxx"

# 3. 博主主页：昵称/粉丝数/获赞/近期笔记标题
node .claude/skills/xhs-research/helpers/xhs.mjs user "https://www.xiaohongshu.com/user/profile/xxxxxx"
```

## 输出解读

- `blocked:true` → 风控/需登录，**立即停**，等 30 分钟再试或重 login
- `risk_control:true` → 检测到"操作频繁"，同上
- 笔记点赞/收藏数正常渲染（小红书数字不加密），可信

## 已知坑

1. **搜索结果需登录**：未登录只看到少量结果且弹登录框，必须先 login。
2. **笔记正文 web 端完整可见**，但图片/视频是懒加载，抓文本即可。
3. **风控阈值动态**：即使低频也可能触发，抓到风险信号立刻停，别侥幸。
4. **DOM 变动**：selector 失效返回空，需更新。

## 依赖

playwright：`npm i -g playwright` 或先 `npx playwright` 触发缓存。
