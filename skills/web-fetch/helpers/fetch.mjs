#!/usr/bin/env node
// 无头浏览器抓取：node fetch.mjs url URL1 URL2 ... | node fetch.mjs search "关键词"
import { createRequire } from 'module';
import { existsSync, readdirSync } from 'fs';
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

const mode = process.argv[2];
const args = process.argv.slice(3);
if (!mode || !args.length) {
  console.error('用法: node fetch.mjs url URL1 [URL2 ...] | node fetch.mjs search "关键词"');
  process.exit(1);
}

const isMobile = (url) => /^https?:\/\/m\./.test(url);
const UA_DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0 Safari/537.36';
const UA_MOBILE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

function buildTargets() {
  if (mode === 'url') return args.map(u => ({ name: u, url: u }));
  const q = args.join(' ');
  return [{ name: `必应搜索: ${q}`, url: `https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=en&cc=US` }];
}

async function extract(page, isSearch) {
  if (isSearch) {
    const items = await page.evaluate(() => {
      const out = [];
      document.querySelectorAll('li.b_algo').forEach(li => {
        const h = li.querySelector('h2')?.innerText?.trim();
        const p = li.querySelector('.b_caption p, .b_lineclamp2, .b_lineclamp4, p')?.innerText?.trim();
        const a = li.querySelector('h2 a')?.href;
        if (h) out.push(`### ${h}${a ? `\n${a}` : ''}${p ? `\n${p}` : ''}`);
      });
      return out.join('\n\n');
    });
    if (items) return items.slice(0, 8000);
  }
  return await page.evaluate(() => {
    const t = document.body?.innerText || '';
    return t.replace(/\s+\n/g, '\n').replace(/\n{3,}/g, '\n\n').slice(0, 8000);
  });
}

const browser = await chromium.launch({ headless: true });
for (const t of buildTargets()) {
  const mobile = isMobile(t.url);
  const ctx = await browser.newContext({
    userAgent: mobile ? UA_MOBILE : UA_DESKTOP,
    viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
    locale: 'en-US',
    extraHTTPHeaders: { 'Accept-Language': 'en-US,en;q=0.9' },
  });
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
  });
  const page = await ctx.newPage();
  // 修复无 charset 的 text/* 响应（避免 UTF-8 正文按 ISO-8859-1 解码乱码）。
  // 关键：fulfill 时必须删掉 content-encoding / content-length，否则浏览器会对
  // 已解压的 body 二次解压，导致整页渲染成乱码文本。
  try {
    await page.goto(t.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    if (mode === 'search') {
      await page.waitForSelector('li.b_algo h2 a', { timeout: 20000 }).catch(() => {});
      await page.waitForTimeout(2000);
    } else {
      await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    }
    const txt = await extract(page, mode === 'search');
    console.log(`\n===== ${t.name} =====`);
    console.log(txt.trim() || '(空)');
  } catch (e) {
    console.log(`\n===== ${t.name} (FAIL) =====`);
    console.log(String(e).slice(0, 300));
  }
  await page.close();
  await ctx.close();
}
await browser.close();
