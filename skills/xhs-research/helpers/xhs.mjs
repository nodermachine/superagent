#!/usr/bin/env node
// 小红书抓取（防封号优先，需登录态）
// 用法:
//   node xhs.mjs login                    → 有头浏览器，用小号扫码登录
//   node xhs.mjs search "关键词"          → 搜笔记(前20条)，标题/作者/点赞/链接
//   node xhs.mjs note <noteUrl>           → 单条笔记正文+互动数据
//   node xhs.mjs user <userUrl>           → 博主主页粉丝数+近期笔记
//
// ⚠️ 防封：随机延迟 15-25s、模拟滚动、风控即停、单次硬上限 8 请求。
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

const PROFILE_DIR = join(process.cwd(), '.cache', 'xhs-profile');
const MAX_REQUESTS = 8; // 单次运行硬上限（曾因 15 仍触发风控，收紧到 8）
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0 Safari/537.36';

let requestCount = 0;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const randSleep = () => sleep(15000 + Math.random() * 10000); // 15-25s 随机（search/browse 之间）

const mode = process.argv[2];
const arg = process.argv.slice(3).join(' ').trim();
if (!mode || (mode !== 'login' && !arg)) {
  console.error('用法: node xhs.mjs login | search "关键词" | note <url> | user <url>');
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
    args: [
      '--disable-blink-features=AutomationControlled',
      '--disable-features=IsolateOrigins,site-per-process',
      '--disable-infobars',
      '--no-first-run',
      '--no-default-browser-check',
    ],
  });
  await ctx.addInitScript(() => {
    // webdriver 标志
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    // plugins 伪装成真实插件
    Object.defineProperty(navigator, 'plugins', {
      get: () => [
        { name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
        { name: 'Chrome PDF Viewer', filename: 'internal-pdf-viewer', description: '' },
        { name: 'Native Client', filename: 'internal-nacl-plugin', description: '' },
      ],
    });
    Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh', 'en'] });
    // chrome 对象
    window.chrome = window.chrome || { runtime: {}, app: { isInstalled: false } };
    // permissions 伪装
    const originalQuery = navigator.permissions && navigator.permissions.query;
    if (originalQuery) {
      navigator.permissions.query = (params) => (
        params.name === 'notifications'
          ? Promise.resolve({ state: Notification.permission })
          : originalQuery(params)
      );
    }
    // WebGL vendor/renderer 伪装
    const getParameter = WebGLRenderingContext.prototype.getParameter;
    WebGLRenderingContext.prototype.getParameter = function (p) {
      if (p === 37445) return 'Intel Inc.';
      if (p === 37446) return 'Intel Iris OpenGL Engine';
      return getParameter.call(this, p);
    };
  });
  return ctx;
}

// 模拟真人阅读：随机滚动 + 停留
async function humanRead(page) {
  await page.waitForTimeout(2000 + Math.random() * 2000);
  for (let i = 0; i < 2 + Math.floor(Math.random() * 2); i++) {
    await page.evaluate(() => window.scrollBy(0, 300 + Math.random() * 500));
    await page.waitForTimeout(1500 + Math.random() * 1500);
  }
}

// 风控检测
async function checkRisk(page) {
  const txt = await page.evaluate(() => document.body?.innerText?.slice(0, 500) || '');
  const risk = /操作频繁|滑动验证|安全验证|验证码|登录失效|异常|captcha|风险/i.test(txt);
  const needLogin = /扫码登录|登录后查看|请先登录/.test(txt) && !/退出|个人中心/.test(txt);
  return { risk, needLogin, sample: txt.slice(0, 200) };
}

function guard() {
  requestCount++;
  if (requestCount > MAX_REQUESTS) {
    console.log(JSON.stringify({ error: `已达单次硬上限 ${MAX_REQUESTS} 请求，强制停止防封号`, request_count: requestCount }, null, 2));
    process.exit(0);
  }
}

// ─── login ───
if (mode === 'login') {
  // 前置 guard：先 headless 探测 .cache/xhs-profile 是否已有有效 web_session，
  // 有则跳过 login（不弹有头浏览器），避免重复扫码触发风控。
  try {
    const probe = await launch(true);
    const p = await probe.newPage();
    await p.goto('https://www.xiaohongshu.com/', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    const cookies = await probe.cookies();
    const ws = cookies.find(c => c.name === 'web_session');
    const now = Date.now() / 1000;
    const valid = ws && (!ws.expires || ws.expires > now) && ws.value && ws.value.length > 10;
    await probe.close();
    if (valid) {
      console.log(JSON.stringify({ login: 'ok', skip: true, reason: 'web_session 仍有效,跳过登录', web_session_expires: ws.expires ? new Date(ws.expires * 1000).toISOString() : null }, null, 2));
      process.exit(0);
    }
    console.error(`[login] 现有登录态无效或缺失（web_session=${ws ? 'expired/short' : 'absent'}），继续扫码登录`);
  } catch (e) {
    console.error(`[login] 前置探测失败(${String(e).slice(0, 120)})，降级为直接登录`);
  }
  const ctx = await launch(false);
  const page = ctx.pages()[0] || await ctx.newPage();
  await page.goto('https://www.xiaohongshu.com/');
  const wait = parseInt(process.env.XHS_WAIT || '300', 10);
  console.log(`\n>>> 已打开小红书，请用小号扫码登录。等待 ${wait} 秒，请从容扫码，到点自动保存...`);
  // 不提前 break：即使检测到元素也等满，避免误判残留 session。每 10 秒打印一次剩余时间。
  const start = Date.now();
  while (Date.now() - start < wait * 1000) {
    await sleep(10000);
    const left = Math.round((wait * 1000 - (Date.now() - start)) / 1000);
    console.log(`>>> 剩余 ${left}s，登录完不用管，到点自动保存`);
  }
  await ctx.close();
  console.log(`>>> 登录态已保存到 ${PROFILE_DIR}`);
  process.exit(0);
}

// ─── search ───
if (mode === 'search') {
  // headless 隐藏模式（已加 stealth 伪装绕过检测）
  const ctx = await launch(true);
  const page = await ctx.newPage();
  guard();
  const url = `https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(arg)}&source=web_search_result_notes`;
  console.error(`[search] ${url}`);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await humanRead(page);
    const items = await page.evaluate(() => {
      const out = [];
      // 小红书笔记卡片 selector（多套备选）
      const cards = document.querySelectorAll(
        'section.note-item, [class*="note-item"], .feeds-container section, [class*="search-result"] section'
      );
      cards.forEach(c => {
        const title = c.querySelector('[class*="title"], [class*="desc"], .note-title, a.title')?.innerText?.trim();
        const author = c.querySelector('[class*="author"] [class*="name"], [class*="nick"], .user-nick')?.innerText?.trim();
        const like = c.querySelector('[class*="like"], [class*="count"], .like-wrapper span')?.innerText?.trim();
        const link = c.querySelector('a[href*="/explore/"], a[href*="/search_result/"]')?.href;
        if (title) out.push({ title, author, like_raw: like, link });
      });
      return out;
    });
    const { risk, needLogin, sample } = await checkRisk(page);
    const cookies = await ctx.cookies();
    console.log(JSON.stringify({ query: arg, count: items.length, risk_control: risk, blocked: needLogin, sample_body: sample, cookie_names: cookies.map(c => c.name), items: items.slice(0, 20) }, null, 2));
  } catch (e) {
    console.log(JSON.stringify({ query: arg, error: String(e).slice(0, 500) }, null, 2));
  }
  await ctx.close();
}

// ─── browse（从搜索列表点击进入抓详情；PC 端直接 URL 访问笔记会被拦）───
if (mode === 'browse') {
  const ctx = await launch(true);
  const page = await ctx.newPage();
  guard();
  const url = `https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(arg)}&source=web_search_result_notes`;
  console.error(`[browse] ${url}`);
  // ⚠️ 防封：默认只抓 1 条，上限 3；单 session 内 browse 至多调用 1 次（曾因连续翻详情触发风控警告）
  const N = Math.min(parseInt(process.env.XHS_N || '1', 10), 3);
  const results = [];
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await humanRead(page);
    for (let i = 0; i < N; i++) {
      guard();
      // 每轮重新获取卡片（点击后 DOM 可能变）
      const cards = await page.$$('section.note-item, [class*="note-item"], .feeds-container section');
      const card = cards[i];
      if (!card) { console.error(`[browse] 第${i+1}张卡片未找到，跳过`); continue; }
      // 点击卡片 + 等新标签页（小红书笔记详情在新 tab 打开）
      const newPagePromise = ctx.waitForEvent('page', { timeout: 10000 }).catch(() => null);
      await card.click().catch(() => {});
      const detailPage = await newPagePromise;
      const grabDetail = async (p) => {
        await p.waitForLoadState('domcontentloaded', { timeout: 30000 }).catch(() => {});
        await humanRead(p);
        return await p.evaluate(() => {
          const pick = (s) => document.querySelector(s)?.innerText?.trim() || null;
          const comments = [];
          document.querySelectorAll('[class*="comment-item"], .comment-item').forEach(c => {
            const t = c.innerText?.trim();
            if (t && t.length < 500) comments.push(t.replace(/\n{2,}/g, '\n'));
          });
          return {
            title: pick('[class*="note-title"], #detail-title, [class*="title"]'),
            desc: pick('[class*="note-content"], #detail-desc, [class*="desc"]'),
            author: pick('[class*="author"] [class*="name"], [class*="user-nick"], .username'),
            like_raw: pick('[class*="like-wrapper"] [class*="count"], [class*="like-count"]'),
            collect_raw: pick('[class*="collect-wrapper"] [class*="count"]'),
            comment_count_raw: pick('[class*="chat-wrapper"] [class*="count"]'),
            comments: comments.slice(0, 15)
          };
        }).catch(() => ({}));
      };
      if (detailPage) {
        const data = await grabDetail(detailPage);
        results.push(data);
        await detailPage.close();
      } else {
        // fallback：同窗口导航
        const data = await grabDetail(page);
        results.push(data);
        await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
        await humanRead(page);
      }
      await randSleep();
    }
    const { risk, needLogin } = await checkRisk(page);
    console.log(JSON.stringify({ query: arg, fetched: results.length, risk_control: risk, blocked: needLogin, notes: results }, null, 2));
  } catch (e) {
    console.log(JSON.stringify({ query: arg, error: String(e).slice(0, 500), notes: results }, null, 2));
  }
  await ctx.close();
}

// ─── note（单条笔记直连 URL；带登录态单请求，低风险）───
if (mode === 'note') {
  const ctx = await launch(true);
  const page = await ctx.newPage();
  guard();
  await randSleep();
  try {
    await page.goto(arg, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await humanRead(page);
    const data = await page.evaluate(() => {
      const pick = (s) => document.querySelector(s)?.innerText?.trim() || null;
      const comments = [];
      document.querySelectorAll('[class*="comment-item"], .comment-item').forEach(c => {
        const t = c.innerText?.trim();
        if (t && t.length < 500) comments.push(t.replace(/\n{2,}/g, '\n'));
      });
      return {
        title: pick('[class*="note-title"], #detail-title, [class*="title"]'),
        desc: pick('[class*="note-content"], #detail-desc, [class*="desc"]'),
        author: pick('[class*="author"] [class*="name"], [class*="user-nick"], .username'),
        like_raw: pick('[class*="like-wrapper"] [class*="count"], [class*="like-count"]'),
        collect_raw: pick('[class*="collect-wrapper"] [class*="count"]'),
        comment_count_raw: pick('[class*="chat-wrapper"] [class*="count"]'),
        comments: comments.slice(0, 15)
      };
    }).catch(() => ({}));
    const { risk, needLogin, sample } = await checkRisk(page);
    console.log(JSON.stringify({ url: arg, risk_control: risk, blocked: needLogin, sample_body: sample, ...data }, null, 2));
  } catch (e) {
    console.log(JSON.stringify({ url: arg, error: String(e).slice(0, 500) }, null, 2));
  }
  await ctx.close();
}

// ─── user（博主主页，可直接 URL 访问）───
if (mode === 'user') {
  const ctx = await launch(true);
  const page = await ctx.newPage();
  guard();
  await randSleep();
  try {
    await page.goto(arg, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await humanRead(page);
    const data = await page.evaluate(() => {
      const pick = (s) => document.querySelector(s)?.innerText?.trim() || null;
      const notes = [];
      document.querySelectorAll('[class*="note-item"], section.note-item').forEach(n => {
        const t = n.querySelector('[class*="title"], [class*="desc"]')?.innerText?.trim();
        if (t) notes.push(t);
      });
      return { name: pick('[class*="user-name"], [class*="nickname"], .username'), fans_raw: pick('[class*="fans"], [class*="follower"]'), like_raw: pick('[class*="interact"], [class*="like"]'), recent_notes: notes.slice(0, 10) };
    });
    const { risk, needLogin, sample } = await checkRisk(page);
    console.log(JSON.stringify({ url: arg, risk_control: risk, blocked: needLogin, sample_body: sample, ...data }, null, 2));
  } catch (e) {
    console.log(JSON.stringify({ url: arg, error: String(e).slice(0, 500) }, null, 2));
  }
  await ctx.close();
}
