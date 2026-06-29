#!/usr/bin/env node
// 抖音抓取（防封号优先，需登录态）
// 用法:
//   node dy.mjs login                     → 有头浏览器，用小号扫码登录 douyin.com
//   node dy.mjs search "关键词"           → 搜视频(前20条)，标题/作者/点赞/链接
//   node dy.mjs user <userUrl>            → 博主主页 昵称/粉丝/获赞/近期作品
//   node dy.mjs video <videoUrl>          → 单条视频 标题/点赞/评论数/分享数
//
// ⚠️ 防封：profile 隔离到 .cache/dy-profile/、随机延迟 10-20s、模拟滚动、
//          风控即停、单次硬上限 15 请求、绝不调签名 API、只读 DOM。
import { createRequire } from 'module';
import { existsSync, readdirSync, mkdirSync, writeFileSync } from 'fs';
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

const PROFILE_DIR = join(process.cwd(), '.cache', 'dy-profile');
const MAX_REQUESTS = 15; // 单次运行硬上限
const KEEP_OPEN = process.env.DY_KEEP_OPEN !== '0'; // 默认开：读数完不关浏览器，等主人手动关窗口/Ctrl-C，避免操作中被中断
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0 Safari/537.36';

let requestCount = 0;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const randSleep = () => sleep(10000 + Math.random() * 10000); // 10-20s 随机

const mode = process.argv[2];
const arg = process.argv.slice(3).join(' ').trim();
if (!mode || (mode !== 'login' && !arg)) {
  console.error('用法: node dy.mjs login | search "关键词" | user <url> | video <url>');
  process.exit(1);
}

// 抖音数字归一化："1.2w"→12000, "3.4亿"→340000000, "10"→10
function normNum(s) {
  if (!s) return null;
  const m = String(s).replace(/[,\s]/g, '').match(/^([\d.]+)\s*(亿|w|万|k)?$/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  const unit = (m[2] || '').toLowerCase();
  if (unit === '亿') return Math.round(n * 1e8);
  if (unit === 'w' || unit === '万') return Math.round(n * 1e4);
  if (unit === 'k') return Math.round(n * 1e3);
  return Math.round(n);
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
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    Object.defineProperty(navigator, 'plugins', {
      get: () => [
        { name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
        { name: 'Chrome PDF Viewer', filename: 'internal-pdf-viewer', description: '' },
        { name: 'Native Client', filename: 'internal-nacl-plugin', description: '' },
      ],
    });
    Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh', 'en'] });
    window.chrome = window.chrome || { runtime: {}, app: { isInstalled: false } };
    const originalQuery = navigator.permissions && navigator.permissions.query;
    if (originalQuery) {
      navigator.permissions.query = (params) => (
        params.name === 'notifications'
          ? Promise.resolve({ state: Notification.permission })
          : originalQuery(params)
      );
    }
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

// 搜索页结果懒加载触发：抖音搜索结果列表是 lazy load，bodyLen 才几百时
// 卡片根本没渲染。多次向下滚动 + 停留，并尝试等 li 出现。
async function waitForSearchCards(page) {
  const sel = '[data-e2e="scroll-list"] li, [data-e2e="search-result-list"] li, li.SEbmeLLH';
  // 先尝试等卡片出现（最多 8s）
  await page.waitForSelector(sel, { timeout: 8000 }).catch(() => {});
  // 多轮向下滚动触发懒加载，每轮停一下让 DOM 渲染
  for (let i = 0; i < 6; i++) {
    const got = await page.evaluate((s) => document.querySelectorAll(s).length, sel);
    if (got >= 5) break; // 够了就不继续滚
    await page.evaluate(() => window.scrollBy(0, 600 + Math.random() * 400));
    await page.waitForTimeout(1200 + Math.random() * 800);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(800);
}

// 预热：先访问首页、人类式停留滚动，再跳目标页。
// 实测发现：新 profile 首次直接打 /search/ 会被重定向到「验证码中间页」(body 为空)，
// 先逛首页建立正常浏览轨迹可显著降低触发率。
async function warmup(page) {
  await page.goto('https://www.douyin.com/', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  await humanRead(page);
  await randSleep();
}

// 风控检测（抖音常见信号）
async function checkRisk(page) {
  const { title, body } = await page.evaluate(() => ({ title: document.title || '', body: document.body?.innerText?.slice(0, 500) || '' }));
  const txt = title + ' | ' + body;
  const risk = /操作频繁|滑动验证|安全验证|验证码|登录失效|异常|captcha|风险|滑块|中间页|验证中/i.test(txt);
  const needLogin = /扫码登录|登录后查看|请先登录|未登录/.test(txt) && !/退出|个人中心|我的/.test(txt);
  return { risk, needLogin, sample: (title + ' / ' + body).slice(0, 200) };
}

function guard() {
  requestCount++;
  if (requestCount > MAX_REQUESTS) {
    console.log(JSON.stringify({ error: `已达单次硬上限 ${MAX_REQUESTS} 请求，强制停止防封号`, request_count: requestCount }, null, 2));
    process.exit(0);
  }
}

// 读数完后的收尾：浏览器永不主动关闭（主人要求复用、不自动关）。
// 挂起等主人手动关窗口或 Ctrl-C。Ctrl-C 时才优雅 close 一次（主人发起，非自动）。
async function finish(ctx) {
  console.log('\n>>> 数据已读完。浏览器保持开启，可继续手动操作；关掉浏览器窗口或 Ctrl-C 退出。');
  await new Promise((resolve) => {
    ctx.on('close', resolve);
    process.on('SIGINT', async () => { try { await ctx.close(); } catch {} resolve(); });
  });
}

// search 专用收尾：浏览器保持开启，每 8s 自动重读当前页 DOM。
// 主人手动操作（登录/滚动/换搜索词）让真实结果加载后，count 一变化就重新输出；
// 首次出现真实卡片（outerHTML 较长，非空骨架）时把完整 HTML 写到 .cache/dy-card.html 供 selector 定位。
// 初始若已读到真实数据则立即 dump，不等变化。关窗口或 Ctrl-C 退出。
async function pollSearch(ctx, page, arg, lastCount) {
  let last = lastCount;
  let dumped = false;
  const tryDump = async () => {
    if (dumped) return;
    try {
      const html = await page.evaluate(() => document.querySelector('li.SEbmeLLH, [data-e2e="scroll-list"] li')?.outerHTML || '');
      if (html && html.length > 300) { writeFileSync('.cache/dy-card.html', html); dumped = true; console.log('>>> 已写入第一个卡片完整 HTML → .cache/dy-card.html'); }
    } catch {}
  };
  if (last > 0) await tryDump();
  console.log('\n>>> 浏览器保持开启。请在窗口里手动操作（登录/滚动/搜索）让结果加载，每 8s 自动重读，数据变化即输出。关窗口或 Ctrl-C 退出。');
  await new Promise((resolve) => {
    const timer = setInterval(async () => {
      try {
        const items = await readSearchItems(page);
        const { risk, needLogin, sample } = await checkRisk(page);
        const norm = items.slice(0, 20).map(it => ({ ...it, like: normNum(it.like_raw) }));
        if (norm.length !== last) {
          last = norm.length;
          if (norm.length > 0) await tryDump();
          console.log(JSON.stringify({ query: arg, count: norm.length, risk_control: risk, blocked: needLogin, sample_body: sample, items: norm }, null, 2));
        }
      } catch (e) {}
    }, 8000);
    ctx.on('close', () => { clearInterval(timer); resolve(); });
    process.on('SIGINT', async () => { clearInterval(timer); try { await ctx.close(); } catch {} resolve(); });
  });
}

// 读搜索结果卡片（提取出来供救援后复用）
// 字段定位基于 2026-06 实测卡片 DOM：
//   标题/文案: 文本区 div.DCS6T_qh > div.qv25ZNOB > div.VDYK8Xd7
//   作者:      span.MZNczJmS（@ 后那个 span）
//   点赞:      span.cIiU4Muu（封面区点赞图标旁）
//   时长:      div.ckopQfVu
//   链接:      a[href*="/video/"] 的 href
// 注：混淆 class（hash）抖音改版会变，失效时 DY_DUMP=1 重新 dump .cache/dy-card.html 修正。
async function readSearchItems(page) {
  return await page.evaluate(() => {
    const out = [];
    const cards = document.querySelectorAll(
      '[data-e2e="scroll-list"] li, [data-e2e="search-result-list"] li, [data-e2e="search_video-list-item"], li.SEbmeLLH, [class*="search-result"] li'
    );
    cards.forEach(c => {
      // 标题：文本区第一个 div（避开封面区的点赞/时长 span）
      const title = c.querySelector('[class*="VDYK8Xd7"]')?.innerText?.trim()
        || c.querySelector('[class*="DCS6T_qh"] [class*="qv25ZNOB"] > div')?.innerText?.trim()
        || c.querySelector('[class*="DCS6T_qh"] div')?.innerText?.trim();
      // 作者：@ 后的 span
      const author = c.querySelector('[class*="MZNczJmS"]')?.innerText?.trim()
        || c.querySelector('span[class*="E3Qz9sDw"] > span:last-of-type')?.innerText?.trim()
        || c.querySelector('a[href*="/user/"]')?.innerText?.trim();
      // 点赞：封面区点赞图标旁的 span
      const like = c.querySelector('[class*="cIiU4Muu"]')?.innerText?.trim()
        || c.querySelector('[class*="z2lFLtJ0"] span')?.innerText?.trim();
      // 时长
      const duration = c.querySelector('[class*="ckopQfVu"]')?.innerText?.trim();
      const link = c.querySelector('a[href*="/video/"]')?.href || c.querySelector('a[href*="/note/"]')?.href;
      if (title || link) out.push({ title, author, like_raw: like, duration, link });
    });
    return out;
  });
}

// 读博主主页数据
async function readUser(page) {
  return await page.evaluate(() => {
    const pick = (s) => document.querySelector(s)?.innerText?.trim() || null;
    const works = [];
    document.querySelectorAll('[data-e2e="user-post-list"] li, [data-e2e="scroll-item"], [class*="video-list"] li, [class*="user-tab"] a').forEach(n => {
      const t = n.querySelector('[class*="title"], a')?.getAttribute('title') || n.querySelector('[class*="title"], a')?.innerText?.trim();
      const like = n.querySelector('[class*="like"] [class*="count"], [class*="like-count"]')?.innerText?.trim();
      const link = n.querySelector('a[href*="/video/"]')?.href;
      if (t || link) works.push({ title: t, like_raw: like, link });
    });
    return {
      name: pick('[data-e2e="user-info"] [data-e2e="user-info-nickname"], [class*="nickname"], [class*="user-name"]'),
      sec_uid: location.pathname.split('/').pop(),
      fans_raw: pick('[data-e2e="user-fans-count"], [class*="follower"] [class*="count"], [class*="fans"]'),
      like_total_raw: pick('[data-e2e="user-like-count"], [class*="liked"] [class*="count"]'),
      follow_raw: pick('[data-e2e="user-follow-count"], [class*="following"] [class*="count"]'),
      recent_works: works.slice(0, 10),
    };
  });
}

// 读单条视频数据
async function readVideo(page) {
  return await page.evaluate(() => {
    const pick = (s) => document.querySelector(s)?.innerText?.trim() || null;
    const authorLink = document.querySelector('[data-e2e="video-author-avatar"] a, a[href*="/user/"]')?.href;
    return {
      title: pick('[data-e2e="video-desc"], [class*="video-infoDesc"], [class*="title"]'),
      author: pick('[data-e2e="video-author-name"], [class*="author"] [class*="name"], [class*="nickname"]'),
      author_link: authorLink,
      like_raw: pick('[data-e2e="like-count"], [class*="like"] [class*="count"], [class*="like-count"]'),
      comment_raw: pick('[data-e2e="comment-count"], [class*="comment"] [class*="count"]'),
      share_raw: pick('[data-e2e="share-count"], [class*="share"] [class*="count"]'),
      collect_raw: pick('[data-e2e="collect-count"], [class*="collect"] [class*="count"]'),
    };
  });
}

// 风控救援：若当前 headless 则关掉、用同 profile 有头重开并重新打开 targetUrl；
// 然后轮询检测页面状态（每 5s 一次），验证一通过（风控信号消失）立刻继续读数据，
// 不卡固定时间；最多轮询 DY_MANUAL_WAIT 秒（默认 300）防无限等。
// 返回新的 { ctx, page }（headless 切换后 ctx/page 会变；有头模式下保持原对象）。
async function rescueRisk(ctx, page, headless, targetUrl) {
  const maxWait = parseInt(process.env.DY_MANUAL_WAIT || '300', 10);
  console.error(`\n⚠️  检测到风控（验证码中间页/滑块/短信验证）！请在浏览器窗口手动完成验证。`);
  if (headless) {
    console.error(`>>> 当前是无头模式，自动切到有头模式（同 profile）并重新打开目标页...`);
    await ctx.close();
    ctx = await launch(false);
    page = await ctx.newPage();
    guard();
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  } else {
    console.error(`>>> 已是有头模式，请在当前窗口手动过验证。`);
  }
  console.error(`>>> 轮询检测验证状态，最多等 ${maxWait}s，通过即继续读数据...`);
  const start = Date.now();
  let passed = false;
  while (Date.now() - start < maxWait * 1000) {
    await sleep(5000);
    const left = Math.round((maxWait * 1000 - (Date.now() - start)) / 1000);
    const cur = await checkRisk(page).catch(() => ({ risk: true }));
    if (!cur.risk) {
      passed = true;
      console.error(`>>> ✅ 验证已通过，继续读数据（轮询剩余 ${left}s）`);
      break;
    }
    console.error(`>>> 仍在验证页（${(cur.sample || '').slice(0, 40).replace(/\n+/g, ' ')}），剩余 ${left}s，通过后自动继续`);
  }
  if (!passed) console.error(`>>> ⏰ 轮询超时 ${maxWait}s，仍处于验证页，按当前状态读数据`);
  await humanRead(page);
  return { ctx, page };
}

// ─── login ───
if (mode === 'login') {
  const ctx = await launch(false);
  const page = ctx.pages()[0] || await ctx.newPage();
  await page.goto('https://www.douyin.com/', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  const wait = parseInt(process.env.DY_WAIT || '300', 10);
  console.log(`\n>>> 已打开抖音，请用小号扫码登录。等待 ${wait} 秒，请从容扫码，到点自动保存...`);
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
  // 搜索默认有头：headless 下抖音极易弹「验证码中间页」，有头+预热可显著降低触发率。
  // 想强制 headless 调试设 DY_HEADLESS=1。ctx/page 用 let：风控救援时会重开 context。
  let ctx = await launch(process.env.DY_HEADLESS === '1');
  let page = await ctx.newPage();
  guard();
  const url = `https://www.douyin.com/search/${encodeURIComponent(arg)}?type=video`;
  console.error(`[search] ${url}`);
  try {
    await warmup(page);
    guard();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await humanRead(page);
    await waitForSearchCards(page);
    if (process.env.DY_DUMP === '1') {
      const dump = await page.evaluate(() => {
        const e2e = [...new Set([...document.querySelectorAll('[data-e2e]')].map(e => e.getAttribute('data-e2e')))];
        const lis = [...document.querySelectorAll('li, [class*="search"]')].slice(0, 20).map(e => ({ tag: e.tagName, cls: e.className?.toString?.()?.slice(0, 120), e2e: e.getAttribute('data-e2e') }));
        // 打印第 1 个结果卡片的完整 HTML（不截断），用于定位标题/作者/点赞/链接的真实 selector
        const cardHtml = [...document.querySelectorAll('li.SEbmeLLH, [data-e2e="scroll-list"] li')]
          .slice(0, 1).map(l => l.outerHTML);
        return { url: location.href, title: document.title, bodyLen: document.body?.innerText?.length || 0, e2e, lis, cardHtml };
      });
      console.log('[DUMP]', JSON.stringify(dump, null, 2));
      await page.screenshot({ path: '.cache/dy-search.png', fullPage: false }).catch(() => {});
    }
    let items = await readSearchItems(page);
    let { risk, needLogin, sample } = await checkRisk(page);
    // 风控救援：切有头 + 等主人手动过验证 + 重读
    if (risk) {
      const r = await rescueRisk(ctx, page, process.env.DY_HEADLESS === '1', url);
      ctx = r.ctx; page = r.page;
      guard();
      await waitForSearchCards(page);
      if (process.env.DY_DUMP === '1') {
        await page.screenshot({ path: '.cache/dy-search-after-rescue.png', fullPage: false }).catch(() => {});
      }
      items = await readSearchItems(page);
      const r2 = await checkRisk(page);
      risk = r2.risk; needLogin = r2.needLogin; sample = r2.sample;
    }
    const cookies = await ctx.cookies();
    const itemsNorm = items.slice(0, 20).map(it => ({ ...it, like: normNum(it.like_raw) }));
    console.log(JSON.stringify({ query: arg, count: itemsNorm.length, risk_control: risk, blocked: needLogin, sample_body: sample, cookie_names: cookies.map(c => c.name), items: itemsNorm }, null, 2));
    await pollSearch(ctx, page, arg, itemsNorm.length);
  } catch (e) {
    console.log(JSON.stringify({ query: arg, error: String(e).slice(0, 500) }, null, 2));
    await finish(ctx);
  }
}

// ─── user（博主主页）───
if (mode === 'user') {
  let ctx = await launch(process.env.DY_HEADLESS === '1');
  let page = await ctx.newPage();
  guard();
  await warmup(page);
  guard();
  try {
    await page.goto(arg, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await humanRead(page);
    let data = await readUser(page);
    let { risk, needLogin, sample } = await checkRisk(page);
    if (risk) {
      const r = await rescueRisk(ctx, page, process.env.DY_HEADLESS === '1', arg);
      ctx = r.ctx; page = r.page;
      guard();
      data = await readUser(page);
      const r2 = await checkRisk(page);
      risk = r2.risk; needLogin = r2.needLogin; sample = r2.sample;
    }
    const norm = (d) => ({ ...d, fans: normNum(d.fans_raw), like_total: normNum(d.like_total_raw), follow: normNum(d.follow_raw),
      recent_works: d.recent_works.map(w => ({ ...w, like: normNum(w.like_raw) })) });
    console.log(JSON.stringify({ url: arg, risk_control: risk, blocked: needLogin, sample_body: sample, ...norm(data) }, null, 2));
  } catch (e) {
    console.log(JSON.stringify({ url: arg, error: String(e).slice(0, 500) }, null, 2));
  }
  await finish(ctx);
}

// ─── video（单条视频）───
if (mode === 'video') {
  let ctx = await launch(process.env.DY_HEADLESS === '1');
  let page = await ctx.newPage();
  guard();
  await warmup(page);
  guard();
  try {
    await page.goto(arg, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await humanRead(page);
    let data = await readVideo(page);
    let { risk, needLogin, sample } = await checkRisk(page);
    if (risk) {
      const r = await rescueRisk(ctx, page, process.env.DY_HEADLESS === '1', arg);
      ctx = r.ctx; page = r.page;
      guard();
      data = await readVideo(page);
      const r2 = await checkRisk(page);
      risk = r2.risk; needLogin = r2.needLogin; sample = r2.sample;
    }
    console.log(JSON.stringify({ url: arg, risk_control: risk, blocked: needLogin, sample_body: sample,
      ...data,
      like: normNum(data.like_raw), comment: normNum(data.comment_raw),
      share: normNum(data.share_raw), collect: normNum(data.collect_raw) }, null, 2));
  } catch (e) {
    console.log(JSON.stringify({ url: arg, error: String(e).slice(0, 500) }, null, 2));
  }
  await finish(ctx);
}
