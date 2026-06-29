#!/usr/bin/env node
// 大众点评抓取（需登录态，首次运行用 login 模式让主人手动登录）
// 用法:
//   node dianping.mjs login                  → 有头浏览器打开点评首页，主人登录后回车保存登录态
//   node dianping.mjs search "汉服妆造"      → 按关键词搜西安店铺，输出 JSON 列表
//   node dianping.mjs shop <shopUrl>         → 抓单店详情(套餐/评分/评价数/地址)
//   node dianping.mjs reviews <shopUrl>      → 抓单店评价文本
//
// ⚠️ 已知坑：大众点评的数字(评分/价格/销量)用 SVG 字体加密，抓出来可能是乱码或错位。
//    第一版先抓文本类(店名/地址/评价正文)，数字类标注 raw 供后续字体解密。
import { createRequire } from 'module';
import { existsSync, readdirSync, mkdirSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

function resolvePlaywright() {
  try { return createRequire(join(process.cwd(), 'package.json'))('playwright'); } catch {}
  try { return createRequire(join(homedir(), 'package.json'))('playwright'); } catch {}
  const npxDir = join(homedir(), '.npm', '_npx');
  if (existsSync(npxDir)) {
    for (const d of readdirSync(npxDir)) {
      try { return createRequire(join(npxDir, d, 'node_modules', 'playwright', 'package.json'))('playwright'); } catch {}
    }
  }
  throw new Error('playwright 未找到：npm i -g playwright 或先 npx playwright 触发缓存');
}
const { chromium } = resolvePlaywright();

const PROFILE_DIR = join(process.cwd(), '.cache', 'dianping-profile');
// 西安城市 ID=17，如换城市改这里
const CITY_ID = process.env.DP_CITY_ID || '17';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0 Safari/537.36';

const mode = process.argv[2];
const arg = process.argv.slice(3).join(' ').trim();
if (!mode || (mode !== 'login' && !arg)) {
  console.error('用法: node dianping.mjs login | search "关键词" | shop <url> | reviews <url>');
  process.exit(1);
}

async function launch(headless) {
  mkdirSync(PROFILE_DIR, { recursive: true });
  const ctx = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless,
    userAgent: UA,
    viewport: { width: 1280, height: 900 },
    locale: 'zh-CN',
    extraHTTPHeaders: { 'Accept-Language': 'zh-CN,zh;q=0.9' },
  });
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
  });
  return ctx;
}

// 通用：等页面稳定 + 反风控等待
async function settle(page) {
  await page.waitForLoadState('domcontentloaded', { timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(3000);
  await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
}

// ───────────────────────── login ─────────────────────────
// 非交互式：打开有头浏览器，等待 WAIT 秒（默认 120）让主人登录，到点自动保存登录态。
// 也可在等待期间检测到登录 cookie 提前完成。用 DP_WAIT 环境变量调时长。
if (mode === 'login') {
  const ctx = await launch(false); // 有头
  const page = ctx.pages()[0] || await ctx.newPage();
  await page.goto('https://www.dianping.com/');
  const wait = parseInt(process.env.DP_WAIT || '120', 10);
  console.log(`\n>>> 已打开大众点评首页，请在浏览器里登录（扫码或账密）。`);
  console.log(`>>> 等待 ${wait} 秒，期间检测到登录态会提前完成...`);
  const start = Date.now();
  let logged = false;
  while (Date.now() - start < wait * 1000) {
    await new Promise(r => setTimeout(r, 3000));
    const hasLogin = await page.evaluate(() => {
      const txt = document.body?.innerText || '';
      return /退出登录|个人中心|我的点评|账号管理/.test(txt) ||
             !!document.querySelector('[class*="userAvatar"], [class*="user-name"], [class*="nickName"]');
    }).catch(() => false);
    if (hasLogin) { logged = true; break; }
  }
  await ctx.close();
  console.log(`>>> 登录态${logged ? '已检测到并' : '超时但仍'}保存到 ${PROFILE_DIR}`);
  process.exit(0);
}

// ───────────────────────── search ─────────────────────────
if (mode === 'search') {
  const ctx = await launch(true);
  const page = await ctx.newPage();
  const url = `https://www.dianping.com/search/keyword/${CITY_ID}/0_${encodeURIComponent(arg)}`;
  console.error(`[search] ${url}`);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await settle(page);
    const items = await page.evaluate(() => {
      const out = [];
      // 多套备选 selector，大众点评 DOM 经常变
      const cards = document.querySelectorAll(
        '.shop-list li, .content .shop-list li, [class*="shopList"] li, .shopCard, [class*="shop-card"]'
      );
      cards.forEach(li => {
        const name = li.querySelector('[class*="tit"], .shopname, h4, [class*="shopName"]')?.innerText?.trim();
        const addr = li.querySelector('[class*="addr"], [class*="address"]')?.innerText?.trim();
        const score = li.querySelector('[class*="score"], [class*="star"], [class*="rating"]')?.innerText?.trim();
        const tag = li.querySelector('[class*="tag"], [class*="category"], [class*="type"]')?.innerText?.trim();
        const link = li.querySelector('a[href*="/shop/"]')?.href;
        if (name) out.push({ name, addr, score_raw: score, tag, link });
      });
      return out;
    });
    // 检测登录态/风控
    const bodyText = await page.evaluate(() => document.body?.innerText?.slice(0, 200) || '');
    const blocked = /登录|验证|滑动|安全验证|captcha/i.test(bodyText);
    console.log(JSON.stringify({ query: arg, count: items.length, blocked, sample_body: bodyText.slice(0, 200), items }, null, 2));
  } catch (e) {
    console.log(JSON.stringify({ query: arg, error: String(e).slice(0, 500) }, null, 2));
  }
  await ctx.close();
}

// ───────────────────────── shop / reviews ─────────────────────────
if (mode === 'shop' || mode === 'reviews') {
  const ctx = await launch(true);
  const page = await ctx.newPage();
  try {
    // reviews 模式访问评价专页
    const targetUrl = mode === 'reviews' && !/review_all/.test(arg) ? arg.replace(/\/$/, '') + '/review_all' : arg;
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await settle(page);
    if (mode === 'reviews') {
      // 滚动加载更多评价
      for (let i = 0; i < 3; i++) {
        await page.evaluate(() => window.scrollBy(0, 1500));
        await page.waitForTimeout(1500);
      }
    }
    if (mode === 'shop') {
      const data = await page.evaluate(() => {
        const pick = (sels) => document.querySelector(sels)?.innerText?.trim() || null;
        const name = pick('h1, [class*="shopName"], [class*="title"]');
        const score = pick('[class*="score"], [class*="star"], [class*="rating"]');
        const reviewCount = pick('[class*="review"] [class*="num"], [class*="comment"] [class*="num"]');
        const addr = pick('[class*="addr"], [class*="address"]');
        const hours = pick('[class*="hour"], [class*="time"], [class*="open"]');
        // 套餐/团购
        const packages = [];
        document.querySelectorAll('[class*="package"], [class*="groupbuy"], [class*="deal"], [class*="sku"]').forEach(p => {
          const t = p.innerText?.trim();
          if (t && t.length < 500) packages.push(t.replace(/\n{2,}/g, '\n'));
        });
        return { name, score_raw: score, review_count_raw: reviewCount, addr, hours, packages: packages.slice(0, 20) };
      });
      const bodyText = await page.evaluate(() => document.body?.innerText?.slice(0, 200) || '');
      const blocked = /登录|验证|滑动|安全验证|captcha/i.test(bodyText);
      console.log(JSON.stringify({ url: arg, blocked, ...data }, null, 2));
    } else {
      // reviews
      const reviews = await page.evaluate(() => {
        const out = [];
        document.querySelectorAll('[class*="review"], [class*="comment"], .comment-list li').forEach(r => {
          const t = r.innerText?.trim();
          if (t && t.length > 10 && t.length < 1000) out.push(t.replace(/\n{2,}/g, '\n'));
        });
        return out;
      });
      const bodyText = await page.evaluate(() => document.body?.innerText?.slice(0, 1500) || '');
      const blocked = /登录|验证|滑动|安全验证|captcha/i.test(bodyText);
      console.log(JSON.stringify({ url: arg, blocked, review_count: reviews.length, sample_body: bodyText, reviews: reviews.slice(0, 30) }, null, 2));
    }
  } catch (e) {
    console.log(JSON.stringify({ url: arg, error: String(e).slice(0, 500) }, null, 2));
  }
  await ctx.close();
}
