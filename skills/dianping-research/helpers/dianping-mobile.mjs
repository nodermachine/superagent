import { createRequire } from 'module';
import { existsSync, readdirSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
function resolvePlaywright() {
  try { return createRequire(join(process.cwd(), 'package.json'))('playwright'); } catch {}
  try { return createRequire(join(homedir(), 'package.json'))('playwright'); } catch {}
  const npxDir = join(homedir(), '.npm', '_npx');
  if (existsSync(npxDir)) for (const d of readdirSync(npxDir)) { try { return createRequire(join(npxDir, d, 'node_modules', 'playwright', 'package.json'))('playwright'); } catch {} }
  throw new Error('no playwright');
}
const { chromium } = resolvePlaywright();
const PROFILE = join(process.cwd(), '.cache', 'dianping-profile');
const sid = process.argv[2].split('/shop/')[1];
const ctx = await chromium.launchPersistentContext(PROFILE, { headless: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1', viewport: { width: 390, height: 844 }, locale: 'zh-CN' });
await ctx.addInitScript(() => { Object.defineProperty(navigator, 'webdriver', { get: () => false }); });
const page = await ctx.newPage();

// 1) shop page: enriched metadata
await page.goto('https://m.dianping.com/shop/' + sid, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(e=>console.log('shop err',String(e).slice(0,80)));
await page.waitForTimeout(3500);
const meta = await page.evaluate(() => {
  const txt = document.body?.innerText || '';
  const pickRe = (re) => { const m = txt.match(re); return m ? m[1] : null; };
  return {
    name: pickRe(/打开App\s*\n\s*\d*\s*\n\s*([^\n]{2,40})/) || pickRe(/^[^\n]{2,40}/),
    addr: pickRe(/营业中[\d:]+\s*-\s*[\d:]+\s*\n\s*([^\n]{4,80})/) || pickRe(/([一-龥A-Za-z0-9()（）]{8,80}号[^\n]{0,40})/),
    score_raw: pickRe(/([0-9]\.\d)\s*\n?\s*\d+条/) || pickRe(/[^\d](\d\.\d)[^\d]/),
    review_count_raw: pickRe(/(\d+)条/) || pickRe(/查看全部\s*(\d+)条/) || pickRe(/全部\s*(\d+)条评价/),
    price_raw: pickRe(/¥\s*(\d+)\/人/) || pickRe(/(\d+)\/人/),
    region: pickRe(/([一-龥]+(?:商圈|路沿线|新区|新城|门|塔|街|路))\s*\n?\s*茶馆/),
    hours: pickRe(/(营业中[\d:]+\s*-\s*[\d:]+|[\d:]+\s*-\s*[\d:]+)/),
    metro: pickRe(/距(地铁[^\n]{0,40})/),
  };
});

// 2) review_all page: tags + reviews
await page.goto('https://m.dianping.com/shop/' + sid + '/review_all', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(e=>console.log('rev err',String(e).slice(0,80)));
for (let i=0;i<3;i++){ await page.evaluate(()=>window.scrollBy(0,1500)); await page.waitForTimeout(1200); }
const rv = await page.evaluate(() => {
  const txt = document.body?.innerText || '';
  // tags: 环境(101) 服务(58) ...
  const tagMatches = [...txt.matchAll(/([一-龥]{2,8})\((\d+)\)/g)].map(m=>m[1]+'('+m[2]+')');
  // total review count
  const totalM = txt.match(/查看全部\s*(\d+)条评价|全部\s*(\d+)条评价/);
  // individual reviews: split by date markers
  const reviews = [];
  const parts = txt.split(/(\d{1,2}月\d{1,2}日\s*\d{1,2}:\d{2})/);
  for (let i=1;i<parts.length;i+=2){
    const date = parts[i];
    let body = (parts[i+1]||'').split('全文')[0].trim();
    body = body.replace(/^关注\s*打分\s*/, '').replace(/\n+/g,' ').trim();
    const pm = body.match(/¥\s*(\d+)\/人/);
    if (body.length > 15) reviews.push({ date, price_raw: pm?pm[1]:null, text: body.slice(0,400) });
  }
  return { tags: tagMatches.slice(0,15), review_total_raw: totalM? (totalM[1]||totalM[2]) : null, reviews: reviews.slice(0,8) };
});
console.log(JSON.stringify({ sid, meta, review_total_raw: rv.review_total_raw, tags: rv.tags, reviews: rv.reviews }, null, 2));
await ctx.close();
