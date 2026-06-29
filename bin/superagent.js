#!/usr/bin/env node

/**
 * bin/superagent.js — CLI 入口
 *
 * 用法:
 *   superagent              # 启动 Agent 服务
 *   superagent init         # 在当前目录初始化配置文件
 *   superagent config       # 交互式配置 API 密钥和网关
 *   superagent --port 8080  # 指定端口
 *   superagent --help       # 显示帮助
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PKG_ROOT = path.resolve(__dirname, '..');

const VERSION = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8')).version;

// ─── 帮助信息 ───
const HELP = `
SuperAgent v${VERSION}
A local AI Agent with Plan-Execute-Reflect architecture.

Usage:
  superagent [options]       Start the agent server
  superagent init            Initialize config files in current directory
  superagent config          Configure API credentials interactively
  superagent config --url <url> --token <token>  Configure via flags

Options:
  --port, -p <port>          Server port (default: 3000, or PORT env)
  --url <url>                Set ANTHROPIC_BASE_URL
  --token <token>            Set ANTHROPIC_AUTH_TOKEN
  --model <model>            Set ANTHROPIC_MODEL
  --help, -h                 Show this help message
  --version, -v              Show version number

Environment Variables:
  ANTHROPIC_BASE_URL         API gateway URL (required)
  ANTHROPIC_AUTH_TOKEN       API auth token (required)
  ANTHROPIC_MODEL            Text model name
  ANTHROPIC_MODEL_VISION     Vision model name
  PORT                       Server port (default: 3000)

Examples:
  superagent                 Start with default settings
  superagent --port 8080     Start on port 8080
  superagent init            Create .env and config files
  superagent config          Interactive API setup
  superagent config --url https://api.anthropic.com --token sk-xxx
`.trim();

// ─── 解析参数 ───
const args = process.argv.slice(2);

if (args.includes('--help') || args.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}

if (args.includes('--version') || args.includes('-v')) {
  console.log(VERSION);
  process.exit(0);
}

// ─── 工具函数：获取 flag 值 ───
function getFlag(arr, flag) {
  const idx = arr.indexOf(flag);
  return idx !== -1 && arr[idx + 1] ? arr[idx + 1] : null;
}

// ─── 工具函数：读取 .env 为对象 ───
function readEnv(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const content = fs.readFileSync(filePath, 'utf8');
  const env = {};
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    env[key] = val;
  }
  return env;
}

// ─── 工具函数：写入 .env ───
function writeEnv(filePath, envObj) {
  // 如果已有文件，就在原文件基础上更新
  if (fs.existsSync(filePath)) {
    let content = fs.readFileSync(filePath, 'utf8');
    for (const [key, val] of Object.entries(envObj)) {
      // 匹配 KEY=value 或 # KEY=value 形式
      const re = new RegExp(`^(#\\s*)?${key}\\s*=.*$`, 'm');
      if (re.test(content)) {
        content = content.replace(re, `${key}=${val}`);
      } else {
        content += `\n${key}=${val}`;
      }
    }
    fs.writeFileSync(filePath, content, 'utf8');
  } else {
    const lines = Object.entries(envObj).map(([k, v]) => `${k}=${v}`);
    fs.writeFileSync(filePath, lines.join('\n') + '\n', 'utf8');
  }
}

// ─── 工具函数：交互式询问 ───
function ask(question, defaultVal = '') {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const suffix = defaultVal ? ` [${defaultVal}]` : '';
  return new Promise((resolve) => {
    rl.question(`${question}${suffix}: `, (answer) => {
      rl.close();
      resolve(answer.trim() || defaultVal);
    });
  });
}

// ─── config 子命令 ───
if (args[0] === 'config') {
  const cwd = process.cwd();
  const envPath = path.join(cwd, '.env');

  // 解析 --url / --token / --model 标志位
  const flagUrl = getFlag(args, '--url');
  const flagToken = getFlag(args, '--token');
  const flagModel = getFlag(args, '--model');

  if (flagUrl || flagToken || flagModel) {
    // 非交互模式：通过命令行参数直接设置
    const updates = {};
    if (flagUrl) updates.ANTHROPIC_BASE_URL = flagUrl;
    if (flagToken) updates.ANTHROPIC_AUTH_TOKEN = flagToken;
    if (flagModel) updates.ANTHROPIC_MODEL = flagModel;

    // 如果 .env 不存在，先从模板复制
    if (!fs.existsSync(envPath)) {
      const src = path.join(PKG_ROOT, '.env.example');
      if (fs.existsSync(src)) fs.copyFileSync(src, envPath);
    }
    writeEnv(envPath, updates);
    console.log('✅ Configuration saved to .env');
    for (const [k, v] of Object.entries(updates)) {
      const display = k.includes('TOKEN') ? v.slice(0, 8) + '...' : v;
      console.log(`   ${k}=${display}`);
    }
    process.exit(0);
  }

  // 交互模式
  console.log('\n🔧 SuperAgent Configuration\n');
  const currentEnv = readEnv(envPath);

  const url = await ask(
    '  API Gateway URL (ANTHROPIC_BASE_URL)',
    currentEnv.ANTHROPIC_BASE_URL || 'https://api.anthropic.com'
  );
  const token = await ask(
    '  API Token (ANTHROPIC_AUTH_TOKEN)',
    currentEnv.ANTHROPIC_AUTH_TOKEN || ''
  );
  const model = await ask(
    '  Model name (ANTHROPIC_MODEL, press Enter to skip)',
    currentEnv.ANTHROPIC_MODEL || ''
  );
  const portInput = await ask(
    '  Server port (PORT)',
    currentEnv.PORT || '3000'
  );

  if (!url || !token) {
    console.error('\n❌ URL and Token are required.');
    process.exit(1);
  }

  const updates = {
    ANTHROPIC_BASE_URL: url,
    ANTHROPIC_AUTH_TOKEN: token,
  };
  if (model) updates.ANTHROPIC_MODEL = model;
  if (portInput && portInput !== '3000') updates.PORT = portInput;

  // 如果 .env 不存在，先从模板复制
  if (!fs.existsSync(envPath)) {
    const src = path.join(PKG_ROOT, '.env.example');
    if (fs.existsSync(src)) fs.copyFileSync(src, envPath);
  }
  writeEnv(envPath, updates);

  console.log('\n✅ Configuration saved to .env');
  console.log(`   ANTHROPIC_BASE_URL=${url}`);
  console.log(`   ANTHROPIC_AUTH_TOKEN=${token.slice(0, 8)}...`);
  if (model) console.log(`   ANTHROPIC_MODEL=${model}`);
  console.log('\n  Run "superagent" to start the server.\n');
  process.exit(0);
}

// ─── init 子命令 ───
if (args[0] === 'init') {
  const cwd = process.cwd();
  const files = [
    { name: '.env', source: '.env.example' },
    { name: 'agent-config.json', source: 'agent-config.json' },
    { name: 'agent-persona.md', source: 'agent-persona.md' },
  ];

  console.log('🚀 Initializing SuperAgent config files...\n');

  for (const { name, source } of files) {
    const dest = path.join(cwd, name);
    if (fs.existsSync(dest)) {
      console.log(`  ⏭  ${name} (already exists, skipped)`);
    } else {
      const src = path.join(PKG_ROOT, source);
      fs.copyFileSync(src, dest);
      console.log(`  ✅ ${name} (created)`);
    }
  }

  console.log(`
Done! Next steps:
  1. Run "superagent config" to set up API credentials
  2. (Optional) Edit agent-config.json to customize agent name
  3. (Optional) Edit agent-persona.md to customize personality
  4. Run: superagent
`);
  process.exit(0);
}

// ─── 解析 --port ───
let port = process.env.PORT || '3000';
const portIdx = args.indexOf('--port') !== -1 ? args.indexOf('--port') : args.indexOf('-p');
if (portIdx !== -1 && args[portIdx + 1]) {
  port = args[portIdx + 1];
}

// ─── 查找 .env 文件 ───
const envFile = path.resolve(process.cwd(), '.env');
const envArgs = fs.existsSync(envFile) ? ['--env-file', envFile] : [];

if (!fs.existsSync(envFile)) {
  // 检查环境变量是否已设置
  if (!process.env.ANTHROPIC_BASE_URL || !process.env.ANTHROPIC_AUTH_TOKEN) {
    console.error(`
❌ Missing configuration!

Either create a .env file or set environment variables:
  ANTHROPIC_BASE_URL=<your-api-url>
  ANTHROPIC_AUTH_TOKEN=<your-token>

Run 'superagent init' to create config files.
`);
    process.exit(1);
  }
}

// ─── 启动服务 ───
const serverPath = path.join(PKG_ROOT, 'src', 'server.js');

const child = spawn(process.execPath, [...envArgs, serverPath], {
  cwd: process.cwd(),
  stdio: 'inherit',
  env: { ...process.env, PORT: port },
});

child.on('exit', (code) => {
  process.exit(code ?? 0);
});

// 转发信号
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => child.kill(sig));
}
