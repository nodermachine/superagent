---
name: dy-research
description: 用无头浏览器抓抖音视频/博主数据(选题对标/流量摸底/达人画像)。**当主人说"查抖音 X 关键词有多少视频"、"看某抖音博主粉丝/作品"、"抓抖音爆款选题"、"这条抖音视频点赞多少"时触发**。⚠️ 抖音风控严，本 skill 内置防封：profile 隔离到 .cache/dy-profile/、用小号登录、随机延迟 10-20 秒、单次硬上限 15 请求、风控即停、绝不调签名 API。
---

# dy-research — 抖音抓取（防封号优先）

## 触发判断

主人常见说法：
- "查抖音 X 关键词的视频"
- "看某抖音博主粉丝多少 / 最近发什么"
- "这条抖音视频数据怎么样"
- 做选题对标 / 达人投放 / 流量摸底需要抖音数据

## ⚠️ 防封号纪律（必读）

抖音对自动化访问极敏感，封号不可逆且申诉无门。本 skill 强制遵守：

1. **登录态隔离**：profile 存 `.cache/dy-profile/`，与小红书、点评、日常账号完全分开。**必须用小号登录**，不要用主人主力号。
2. **极低频**：每次请求间随机 sleep 10-20 秒，单次运行硬上限 15 个请求，超过自动停（[[feedback_loop_max_iterations]]）。
3. **模拟真人**：每页访问后随机滚动 2-3 次，模拟阅读停留；不连续点同类型页面。
4. **风控即救援**：检测到"滑动验证""操作频繁""验证码中间页""短信验证""空白页/重定向到验证"时，脚本**自动切有头模式**（若当前 headless 则关掉、同 profile 有头重开并重新打开目标页），然后**轮询**（每 5s）检测页面状态，主人手动过验证后风控信号一消失**立刻**继续读数据，不卡固定时间；最多轮询 `DY_MANUAL_WAIT` 秒（默认 300）防无限等。超时仍没过就按当前状态读（多半还是空），等 30 分钟再试，**不切换号硬试**。
5. **不批量**：只抓关键样本（搜索前 20 条、指定视频、指定博主主页），不做全量翻页/逐条爬取。
6. **间隔会话**：两次运行之间至少隔 30 分钟，别连跑；一天别超过 3 次完整运行。
7. **绝不调签名 API**：抖音接口需要 `X-Bogus` / `a_bogus` 签名，逆向即封。**只走 web 端页面访问 + DOM 读取**，不碰 API。
8. **不做下载/录屏**：只读页面文本数据，不触发视频下载、不截流。

## 前置：登录态(只做一次，用小号!)

```bash
node .claude/skills/dy-research/helpers/dy.mjs login
```

弹出有头浏览器，**用小号**扫码登录，登录态存 `.cache/dy-profile/`。登录态约 3-7 天过期，抓到 `blocked:true` 重跑 login。

> ⚠️ 抖音 web 端搜索/博主主页**未登录基本看不到数据**，login 是前置硬条件。

## 四种抓法

```bash
# 1. 搜视频：返回标题/作者/点赞/链接 JSON（前 20 条）
node .claude/skills/dy-research/helpers/dy.mjs search "西安汉服"

# 2. 博主主页：昵称/粉丝数/获赞/近期作品标题+点赞
node .claude/skills/dy-research/helpers/dy.mjs user "https://www.douyin.com/user/MS4wLjABxxxxxx"

# 3. 单条视频：标题/点赞/评论数/分享数
node .claude/skills/dy-research/helpers/dy.mjs video "https://www.douyin.com/video/1234567890"

# 4. (可选)热词探测：某关键词下视频数量量级
node .claude/skills/dy-research/helpers/dy.mjs search "关键词" --count
```

## 输出解读

- `blocked:true` → 需登录/登录失效，重跑 login
- `risk_control:true` → 检测到风控，脚本已自动切有头+等主人手动过验证（`DY_MANUAL_WAIT` 秒）后重读；若输出里仍 `risk_control:true` 说明没过，等 30 分钟再试
- `count:0` 且 `risk_control:false` → 风控没触发但 selector 没命中，`DY_DUMP=1` 有头模式定位 DOM
- `login_expired:true` → 登录态失效，重跑 login
- 点赞/评论数为页面渲染值（抖音对大数字会显示 "1.2w" 缩写，脚本会归一化成数字）

## 环境变量（调试用）

- `DY_HEADLESS=1` → 强制无头（默认有头，无头更易触发验证码中间页）
- `DY_DUMP=1` → 打印页面 `data-e2e` 属性列表 + 截图到 `.cache/dy-search.png`，用于定位 selector
- `DY_WAIT=<秒>` → login 模式扫码等待时长，默认 300
- `DY_MANUAL_WAIT=<秒>` → 风控救援轮询上限，默认 300（验证一通过会立即继续，不用等满）
- `DY_KEEP_OPEN=0` → 关闭「读数完保留浏览器」；默认开，读数完不关窗口，挂起等你手动关浏览器或 Ctrl-C，**避免你正在手动操作时被自动关闭打断**

## 已知坑（实测补充）

1. **🔥 验证码中间页（头号坑，2026-06 实测）**：新 profile 首次直接打 `/search/` 会被重定向到「验证码中间页」(`title="验证码中间页"`、bodyLen≈4、DOM 全空)，`checkRisk` 命中 `中间页` 返回 `risk_control:true`、`count:0`。这不是 selector 失效，是风控拦截。**对策**：脚本已加 `warmup()`（先逛首页 + 滚动 + 停留再跳目标页），且 search 默认有头（headless 更易触发）。仍命中就**立即停**，等 30 分钟再试，别连跑。
2. **登录态 OK 仍可能被拦**：实测 cookies 里 `sessionid`/`sid_guard`/`login_time` 都在（登录正常），但首访搜索照样弹验证码中间页 → 风控看的是浏览轨迹/环境指纹，不只看登录态。所以 warmup 是硬需求，不是可选。
3. **headless 易触发风控**：搜索/博主主页在有头模式下通过率明显更高；调试时可 `DY_HEADLESS=1` 强制无头，但正式抓取别用。
4. **搜索结果懒加载**：抖音搜索页结果列表是 lazy load，`goto` 完 `bodyLen` 才几百、卡片根本没进 DOM → 不是 selector 错。脚本已加 `waitForSearchCards()`（`waitForSelector` + 多轮滚动触发懒加载，够 5 条就停）。仍空就延长滚动或检查是否被风控拦在中间页。
5. **数字缩写**：抖音显示 "1.2w" / "3.4亿" 而非完整数字，脚本已做 `w`/`万`/`亿`/`k` 归一化。
6. **博主主页需登录**：未登录只能看到极少内容，粉丝数可能不显示。
7. **风控阈值动态**：即使低频+预热也可能触发，抓到 `risk_control:true` 立刻停，别侥幸、别换号硬试。
8. **🔥 登录态失效 vs 风控 vs 懒加载 三者易混淆（2026-06 实测血泪）**：`count:0` + `risk_control:false` + 卡片是**空骨架**（`li.SEbmeLLH` 里只有抖音 logo svg + 空 div，无 `search-result-card`/无 `a[href*="/video/"]`）→ 不是 selector 错、不是懒加载，是**登录态实际失效**。诊断信号：cookie 里有 `SEARCH_UN_LOGIN_PV_CURR_DAY`（抖音把访问当未登录）。**对策**：重新 `login` 扫码，或在开着的浏览器里手动登录后靠 `pollSearch` 轮询重读（手动登录后真实卡片才下发）。判断顺序：先看 `risk_control`→再看卡片是否空骨架+`SEARCH_UN_LOGIN_PV_CURR_DAY`→最后才怀疑 selector。
9. **selector 命中验证要靠完整 card.html，不要截断**：调试时 `DY_DUMP=1` 输出的 `cardHtml` 不要 `.slice(0,2000)`（封面区 svg path 就占满 2000 字，看不到标题/作者/点赞的真实 DOM）。脚本已改为输出第 1 个卡片完整 outerHTML 到 `.cache/dy-card.html`。2026-06 实测字段位置：标题 `.VDYK8Xd7`、作者 `.MZNczJmS`、点赞 `.cIiU4Muu`、时长 `.ckopQfVu`、链接 `a[href*="/video/"]`。混淆 hash class 抖音改版会变，失效重 dump 即可。
10. **进程残留锁 profile（连环失败坑）**：`pkill` 杀 node 后 chromium 子进程可能残留并锁住 profile，下次 `launchPersistentContext` 立即报 `Target page, context or browser has been closed` / `Execution context was destroyed`。**对策**：启动前先 `pkill -f 'chromium.*dy-profile'` + `rm -f .cache/dy-profile/Default/SingletonLock`。脚本暂未内置自动清理（怕误杀主人正用的浏览器），手动跑这行即可。
11. **浏览器永不主动关（主人强需求）**：`finish()`/`pollSearch()` 都不主动 `ctx.close()`，只挂起等主人关窗口或 Ctrl-C。原因：主人常在浏览器里手动操作（登录/过验证/滚动），脚本读完就关会打断操作。唯一保留的 close 在 `rescueRisk` 的 headless→有头切换（必须关旧 context）和 `login` 扫码保存后。
12. **风控救援用轮询不要用固定 timeout**：早期版本固定等 30s 就继续，主人验证没做完被关。已改 `rescueRisk` 轮询（每 5s 检测 `checkRisk`，风控信号一消失立即继续，上限 `DY_MANUAL_WAIT` 默认 300s）。

## 依赖

playwright：`npm i -g playwright` 或先 `npx playwright` 触发缓存。

## 与其他 skill 的关系

- 复用 `xhs-research/helpers/xhs.mjs` 的 stealth 启动 / 随机延迟 / 风控检测框架（[[reference_fetch_mjs_bing]] 同源思路）。
- profile 各自隔离：dy → `.cache/dy-profile/`，xhs → `.cache/xhs-profile/`，不混用。
