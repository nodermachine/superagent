import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAgent } from './agent.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3000);

for (const key of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN']) {
  if (!process.env[key]) {
    console.error(`[fatal] 缺少环境变量 ${key}，请在 .env 里配置后再启动`);
    process.exit(1);
  }
}

const app = express();
// 图片走 base64 走 JSON,放宽到 30MB(单图建议 ≤5MB,base64 后约 7MB)
app.use(express.json({ limit: '30mb' }));
app.use(express.static(path.join(__dirname, 'public'), {
  // HTML 入口强制 no-cache,确保前端代码改动后浏览器每次都拿最新版
  // (JS/CSS 资源可继续走默认缓存,因为内联在 HTML 里随 HTML 一起更新)
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    }
  },
}));

// 把 marked 当 vendor 静态资源对外暴露
app.get('/vendor/marked.umd.js', (_req, res) => {
  res.sendFile(path.resolve(__dirname, '../node_modules/marked/lib/marked.umd.js'));
});

// agent-config.json:Web UI 显示的 agent/user 名称等。每次请求重读,文件改完立刻生效
const CONFIG_PATH = path.resolve(process.cwd(), 'agent-config.json');
const DEFAULT_CONFIG = { agentName: '个人助理', userName: '你' };
app.get('/api/config', async (_req, res) => {
  try {
    const fs = await import('node:fs/promises');
    const text = await fs.readFile(CONFIG_PATH, 'utf8');
    res.json({ ...DEFAULT_CONFIG, ...JSON.parse(text) });
  } catch {
    res.json(DEFAULT_CONFIG);
  }
});

// Server 启动时间戳，用于前端自愈：发现变化就 reload
const SERVER_START_TIME = Date.now();
app.get('/api/version', (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.json({ startTime: SERVER_START_TIME });
});

// ---------- 重启后自动自测 ----------
// Agent 改完代码重启前会写 .self-test-pending.json,server 启动时读到就暴露给前端,
// 前端 init 时拉取,有 pending 就自动发一条测试消息验证工具是否工作,完成后上报清除
const SELF_TEST_FILE = path.resolve(process.cwd(), '.self-test-pending.json');
app.get('/api/self-test', async (_req, res) => {
  try {
    const fs = await import('node:fs/promises');
    const raw = await fs.readFile(SELF_TEST_FILE, 'utf8');
    res.json(JSON.parse(raw));
  } catch (e) {
    if (e?.code === 'ENOENT') return res.json({ pending: false });
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});
app.post('/api/self-test/done', async (_req, res) => {
  try {
    const fs = await import('node:fs/promises');
    await fs.unlink(SELF_TEST_FILE);
    res.json({ ok: true });
  } catch (e) {
    if (e?.code === 'ENOENT') return res.json({ ok: true });
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

// 头像图片路由:如果项目根有 avatar.png 之类的图片就 serve 出去
app.get('/avatar', async (_req, res) => {
  try {
    const fs = await import('node:fs/promises');
    const cfg = JSON.parse(await fs.readFile(CONFIG_PATH, 'utf8'));
    if (!cfg.avatar) return res.status(404).end();
    const filePath = path.resolve(process.cwd(), cfg.avatar);
    const buf = await fs.readFile(filePath);
    const ext = (cfg.avatar.split('.').pop() || 'png').toLowerCase();
    const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml' }[ext] || 'application/octet-stream';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(buf);
  } catch (e) {
    res.status(404).end();
  }
});

// 动态 SVG favicon:取 agentName 第一个字,珊瑚红渐变背景
function escapeXml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
}
function firstChar(s) {
  return [...String(s || '')][0] || '';
}
// 某些浏览器无视 <link rel="icon"> 仍然请求 /favicon.ico，给它返回 204 静默掉
app.get('/favicon.ico', (_req, res) => res.status(204).end());

app.get('/favicon.svg', async (_req, res) => {
  let agentName = DEFAULT_CONFIG.agentName;
  try {
    const fs = await import('node:fs/promises');
    const cfg = JSON.parse(await fs.readFile(CONFIG_PATH, 'utf8'));
    if (cfg.agentName) agentName = cfg.agentName;
  } catch { /* 用默认 */ }
  const ch = escapeXml(firstChar(agentName) || '助');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#9b87d4"/>
      <stop offset="100%" stop-color="#f0c2dc"/>
    </linearGradient>
  </defs>
  <rect width="64" height="64" rx="14" fill="url(#g)"/>
  <text x="32" y="44" text-anchor="middle"
        font-family="-apple-system,'PingFang SC','Hiragino Sans GB','Microsoft YaHei',system-ui,sans-serif"
        font-size="36" font-weight="700" fill="#fff">${ch}</text>
</svg>`;
  res.setHeader('Content-Type', 'image/svg+xml');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.send(svg);
});

// ---------- 对话历史归档：./sessions/{sessionId}.json ----------
const SESSIONS_DIR = path.resolve(process.cwd(), 'sessions');
// sessionId 只允许字母数字、横线、下划线，防路径穿越
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

async function ensureSessionsDir() {
  const fs = await import('node:fs/promises');
  await fs.mkdir(SESSIONS_DIR, { recursive: true });
}

app.get('/api/sessions', async (_req, res) => {
  try {
    await ensureSessionsDir();
    const fs = await import('node:fs/promises');
    const files = (await fs.readdir(SESSIONS_DIR)).filter((f) => f.endsWith('.json'));
    const items = [];
    for (const f of files) {
      try {
        const raw = await fs.readFile(path.join(SESSIONS_DIR, f), 'utf8');
        const obj = JSON.parse(raw);
        items.push({
          sessionId: obj.sessionId,
          title: obj.title || '(无标题)',
          createdAt: obj.createdAt,
          updatedAt: obj.updatedAt,
        });
      } catch { /* 跳过坏文件 */ }
    }
    // 按 updatedAt 倒序
    items.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    res.json(items);
  } catch (e) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

app.get('/api/sessions/:id', async (req, res) => {
  const { id } = req.params;
  if (!SESSION_ID_RE.test(id)) return res.status(400).json({ error: 'bad id' });
  try {
    const fs = await import('node:fs/promises');
    const raw = await fs.readFile(path.join(SESSIONS_DIR, `${id}.json`), 'utf8');
    res.type('application/json').send(raw);
  } catch (e) {
    if (e?.code === 'ENOENT') return res.status(404).json({ error: 'not found' });
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

app.post('/api/sessions', async (req, res) => {
  const { sessionId, title, history, createdAt } = req.body ?? {};
  if (!sessionId || !SESSION_ID_RE.test(sessionId)) {
    return res.status(400).json({ error: 'bad sessionId' });
  }
  if (!Array.isArray(history) || history.length === 0) {
    return res.status(400).json({ error: 'history 不能为空' });
  }
  try {
    await ensureSessionsDir();
    const fs = await import('node:fs/promises');
    const now = Date.now();
    const filePath = path.join(SESSIONS_DIR, `${sessionId}.json`);
    // 同一 sessionId 已存在 → 保留旧 createdAt
    let prevCreatedAt = null;
    try {
      const old = JSON.parse(await fs.readFile(filePath, 'utf8'));
      if (typeof old?.createdAt === 'number') prevCreatedAt = old.createdAt;
    } catch { /* 文件不存在或损坏，忽略 */ }
    const payload = {
      sessionId,
      title: (typeof title === 'string' && title.trim()) || '(无标题)',
      createdAt: prevCreatedAt ?? (typeof createdAt === 'number' ? createdAt : now),
      updatedAt: now,
      history,
    };
    await fs.writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8');
    res.json({ ok: true, sessionId });
  } catch (e) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

app.delete('/api/sessions/:id', async (req, res) => {
  const { id } = req.params;
  if (!SESSION_ID_RE.test(id)) return res.status(400).json({ error: 'bad id' });
  try {
    const fs = await import('node:fs/promises');
    await fs.unlink(path.join(SESSIONS_DIR, `${id}.json`));
    res.json({ ok: true });
  } catch (e) {
    if (e?.code === 'ENOENT') return res.status(404).json({ error: 'not found' });
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const MAX_IMAGES = 8;

app.post('/api/chat', async (req, res) => {
  const { prompt, sessionId, images } = req.body ?? {};
  const text = typeof prompt === 'string' ? prompt : '';
  const imgs = Array.isArray(images) ? images : [];

  if (!text.trim() && imgs.length === 0) {
    res.status(400).json({ error: 'prompt 和 images 至少要有一个' });
    return;
  }
  if (imgs.length > MAX_IMAGES) {
    res.status(400).json({ error: `图片最多 ${MAX_IMAGES} 张` });
    return;
  }
  for (const img of imgs) {
    if (!img || !ALLOWED_IMAGE_TYPES.has(img.mediaType) || typeof img.base64 !== 'string') {
      res.status(400).json({ error: `图片格式不合法,支持 ${[...ALLOWED_IMAGE_TYPES].join('/')}` });
      return;
    }
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const send = (event, data) => {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  const abortController = new AbortController();
  // 注意:req.on('close') 是「请求体读完」就触发(express.json 一读完就 fire),不能用
  // 真正的「客户端断开」用 res.on('close'),并用 writableEnded 排除"我们自己 end 掉"的正常完成
  res.on('close', () => {
    if (!res.writableEnded && !abortController.signal.aborted) {
      console.log('[chat] 客户端断开 → 中止 agent');
      abortController.abort();
    }
  });

  try {
    for await (const msg of runAgent({ prompt: text, sessionId, images: imgs, abortController })) {
      // plan-execute 阶段事件单独走专用 SSE event,前端渲染成独立卡片
      if (msg?.type === 'plan') send('plan', msg);
      else if (msg?.type === 'reflection') send('reflection', msg);
      else send('message', msg);
      if (msg?.type === 'result') {
        send('done', { sessionId: msg.session_id });
      }
    }
    try { res.end(); } catch {}
  } catch (err) {
    if (abortController.signal.aborted) {
      console.log('[chat] 已中止');
      try { res.end(); } catch {}
      return;
    }
    console.error('[chat] agent 异常:', err);
    try { send('error', { message: err?.message ?? String(err) }); res.end(); } catch {}
  }
});

app
  .listen(PORT, () => {
    console.log(`Listening on http://localhost:${PORT}`);
  })
  .on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[fatal] 端口 ${PORT} 被占用，换一个：PORT=${PORT + 1} npm start`);
    } else {
      console.error('[fatal]', err);
    }
    process.exit(1);
  });
