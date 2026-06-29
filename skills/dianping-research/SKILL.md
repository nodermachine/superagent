---
name: dianping-research
description: 用无头浏览器抓大众点评店铺数据(竞品/价格/评价)。**当主人说"查西安汉服妆造店有多少家"、"抓一下大唐不夜城周边妆造店的价格"、"看看某家点评店的评价"时触发**。需登录态，首次用 login 模式让主人登录。已处理 webdriver 检测；数字类(评分/价格)受字体加密，标注 raw。
---

# dianping-research — 大众点评抓取

## 触发判断

主人常见说法：
- "查一下西安 XX 店有多少家"
- "抓大唐不夜城周边 XX 店的价格/评分"
- "看看这家点评店的评价"
- 做开店规划/竞品分析时需要真实客单价和竞品数量

## 前置：登录态(只做一次)

首次必须先登录，否则搜店和看评价会被风控拦：

```bash
node .claude/skills/dianping-research/helpers/dianping.mjs login
```

会弹出**有头**浏览器，主人手动扫码/账密登录，登录成功后回终端按回车，登录态存到 `.cache/dianping-profile/`，后续复用。

登录态会过期(约几天到两周)，抓到 `blocked:true` 时重跑 login。

## 三种抓法

```bash
# 1. 搜店：返回店名/地址/评分/链接 JSON
node .claude/skills/dianping-research/helpers/dianping.mjs search "汉服妆造"

# 2. 单店详情：套餐/评分/评价数/地址
node .claude/skills/dianping-research/helpers/dianping.mjs shop "https://www.dianping.com/shop/xxxxxx"

# 3. 评价文本
node .claude/skills/dianping-research/helpers/dianping.mjs reviews "https://www.dianping.com/shop/xxxxxx"
```

城市默认西安(CITY_ID=17)，换城市改脚本里的 `CITY_ID` 或设环境变量 `DP_CITY_ID`。

## 输出解读

- `blocked:true` → 被风控/需登录，重跑 login
- `*_raw` 字段 → 数字类(评分/价格/销量)受大众点评 SVG 字体加密，可能是乱码或错位，**不可直接信**。店名/地址/评价正文是正常文本，可信。
- 字体解密后续迭代(OCR 或字体映射表)。

## 移动站(推荐抓 shop 元数据 + 评价)

桌面站 `/review_all` 已被点评关进 App,网页只剩"扫码下载App"页脚,**reviews 模式返回 0 条**。改用移动站,能同时拿到更全的 shop 元数据 + 真实评价正文:

```bash
node .claude/skills/dianping-research/helpers/dianping-mobile.mjs "https://www.dianping.com/shop/<sid>"
```

一次返回:`meta`(score_raw / review_count_raw / price_raw 人均 / region 商圈 / hours / metro 地铁) + `tags` 标签云(如 `环境很好(179)`) + `reviews`(3-8 条正文,带 date / price_raw)。

- 人均/评价数在移动站 shop 页是明文,不走字体加密,但仍标 raw 以防 DOM 变动
- 评价正文按 `M月D日 HH:MM` 日期标记切分,`全文`前的文本即正文
- 移动站 UA:iPhone Safari,viewport 390×844

## 已知坑

1. **字体加密**：评分/价格/销量数字用自定义字体，需解密。第一版只信文本类。
2. **风控**：频繁请求触发滑块验证。建议每次抓间隔 5-10 秒，单次不超过 20 个店。
3. **DOM 变动**：点评前端经常改版，selector 失效时脚本返回空数组，需更新 selector。

## 依赖

playwright：`npm i -g playwright` 或先 `npx playwright` 触发缓存。
