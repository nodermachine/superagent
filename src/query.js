/**
 * src/query.js — SDK 交互层
 *
 * 封装与 @anthropic-ai/claude-agent-sdk 的所有交互细节：
 * - 底层 query 调用（runQuery）
 * - 流式消费 + 状态收集（consumeQuery）
 * - 内容审查降级包装器（withFallback）
 * - Plan JSON 解析（parsePlan）
 * - 辅助工具函数
 *
 * 对上层（agent.js）只暴露 3 个接口：withFallback、phaseModel、parsePlan
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { webMcpServer } from './web-tool.js';
import {
  MODEL_TEXT, MODEL_VISION, MODEL_FALLBACK,
  EXECUTOR_TOOLS, INSPECTION_RE,
  PERSONA_PATH, PROJECT_SKILLS_DIR,
} from './config.js';

// ═══════════════════════════════════════════════
// 辅助函数
// ═══════════════════════════════════════════════

/**
 * 根据是否有图片选择模型
 * 有图片 → MODEL_VISION（多模态），无图片 → MODEL_TEXT（纯文本）
 */
export function phaseModel(images) {
  return images && images.length ? MODEL_VISION : MODEL_TEXT;
}

/** 读取 agent-persona.md（每次调用都重读，改完即生效） */
function loadPersona() {
  try {
    return readFileSync(PERSONA_PATH, 'utf8').trim();
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('[persona] 读取失败:', e.message);
    return '';
  }
}

/** 扫描 .claude/skills/ 目录，提取已注册的 skill 名称列表 */
function listProjectSkills() {
  try {
    const entries = readdirSync(PROJECT_SKILLS_DIR, { withFileTypes: true });
    const names = [];
    for (const e of entries) {
      // symlink 处理：readdirSync 的 Dirent 走 lstat，需 statSync 跟随
      let full;
      try { full = statSync(path.join(PROJECT_SKILLS_DIR, e.name)); } catch { continue; }
      if (!full.isDirectory()) continue;
      try {
        const content = readFileSync(path.join(PROJECT_SKILLS_DIR, e.name, 'SKILL.md'), 'utf8');
        const m = content.match(/^---[\s\S]*?\nname:\s*([^\n]+)/);
        names.push((m?.[1]?.trim()) || e.name);
      } catch { /* SKILL.md 缺失，跳过 */ }
    }
    return names;
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('[skills] 扫描失败:', e.message);
    return [];
  }
}

/** 构建 prompt：纯文本直接返回字符串，带图片则包装为异步可迭代 SDK 用户消息 */
function buildPrompt(text, images) {
  if (!images || images.length === 0) return text;
  const content = [
    ...images.map((img) => ({
      type: 'image',
      source: { type: 'base64', media_type: img.mediaType, data: img.base64 },
    })),
    { type: 'text', text: text || '' },
  ];
  return (async function* () {
    yield { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null };
  })();
}

/** 从各种错误结构中提取可读文本 */
function pickErrorText(msg, err) {
  return [err?.message, err?.stack, msg?.message, msg?.error?.message,
    typeof msg?.error === 'string' ? msg.error : null,
    msg?.data, typeof msg?.data === 'string' ? msg.data : null]
    .filter(Boolean).join('\n');
}

// ═══════════════════════════════════════════════
// SDK 调用封装
// ═══════════════════════════════════════════════

/**
 * 底层 SDK query 调用
 * 将业务参数转换为 claude-agent-sdk 的 options 格式
 */
function runQuery({ prompt, images, model, sessionId, abortController, tools = EXECUTOR_TOOLS, roleAppend = '' }) {
  const persona = loadPersona();
  const projectSkills = listProjectSkills();
  const append = [persona, roleAppend].filter(Boolean).join('\n');
  return query({
    prompt: buildPrompt(prompt, images),
    options: {
      permissionMode: 'bypassPermissions',
      allowDangerouslySkipPermissions: true,
      tools,
      mcpServers: { web: webMcpServer },
      cwd: process.cwd(),
      settingSources: ['project'],
      skills: projectSkills,
      // 关闭扩展思考:模型不再产出 thinking 块,UI 也就没有 💭 思考卡片
      thinking: { type: 'disabled' },
      env: {
        ...process.env,
        ANTHROPIC_API_KEY: process.env.ANTHROPIC_AUTH_TOKEN,
        ANTHROPIC_AUTH_TOKEN: undefined,
        API_TIMEOUT_MS: '300000000',
        ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
        ANTHROPIC_MODEL: model,
      },
      systemPrompt: {
        type: 'preset',
        preset: 'claude_code',
        ...(append ? { append } : {}),
      },
      ...(sessionId ? { resume: sessionId } : {}),
      ...(abortController ? { abortController } : {}),
    },
  });
}

/**
 * 流式消费一次 query，透传所有 msg 给上层
 *
 * 返回的 generator 附带 .state 属性，包含：
 * - text: 累积的 assistant 文本
 * - sessionId: SDK 返回的会话 ID
 * - inspectionHit: 是否命中内容审查
 * - yieldedContent: 是否已产出有效内容
 * - failures: 失败的 tool_result 错误文本数组
 */
function consumeQuery({ prompt, images, model, sessionId, abortController, tools, roleAppend }) {
  const state = {
    text: '',
    sessionId: sessionId ?? null,
    inspectionHit: false,
    yieldedContent: false,
    failures: [],
  };
  const it = runQuery({ prompt, images, model, sessionId, abortController, tools, roleAppend });
  const gen = (async function* () {
    for await (const msg of it) {
      // 命中审查的 error 吞掉，交给上层 withFallback 切兜底模型
      if (msg?.type === 'error' && INSPECTION_RE.test(pickErrorText(msg))) {
        state.inspectionHit = true;
        continue;
      }
      if (msg?.type !== 'error' && msg?.type !== 'result') state.yieldedContent = true;
      if (msg?.type === 'assistant') {
        for (const b of msg.message?.content ?? []) {
          if (b.type === 'text' && b.text) state.text += b.text;
        }
      }
      if (msg?.type === 'user') {
        for (const b of msg.message?.content ?? []) {
          if (b.type === 'tool_result' && b.is_error) {
            const t = typeof b.content === 'string'
              ? b.content
              : (b.content ?? []).map((c) => c.text ?? JSON.stringify(c)).join('\n');
            state.failures.push(t);
          }
        }
      }
      if (msg?.type === 'result' && msg.session_id) state.sessionId = msg.session_id;
      yield msg;
    }
  })();
  gen.state = state;
  return gen;
}

// ═══════════════════════════════════════════════
// 公开接口
// ═══════════════════════════════════════════════

/**
 * 统一的内容审查降级包装器
 *
 * 先用 primaryModel 跑，若命中审查且无有效输出，自动切 MODEL_FALLBACK 重跑。
 * 返回最终的 state 对象（text / sessionId / failures 等）。
 */
export async function* withFallback({ prompt, images, model, sessionId, abortController, tools, roleAppend }) {
  const gen = consumeQuery({ prompt, images, model, sessionId, abortController, tools, roleAppend });
  for await (const msg of gen) yield msg;
  if (gen.state.inspectionHit && !gen.state.yieldedContent) {
    console.warn(`[agent] ${model} 命中内容审查,切 ${MODEL_FALLBACK}`);
    const fb = consumeQuery({ prompt, images, model: MODEL_FALLBACK, sessionId: gen.state.sessionId ?? sessionId, abortController, tools, roleAppend });
    for await (const msg of fb) yield msg;
    return fb.state;
  }
  return gen.state;
}

// ═══════════════════════════════════════════════
// Plan JSON 解析
// ═══════════════════════════════════════════════

/** 校验 plan 对象结构是否合法 */
function validatePlan(obj) {
  if (obj && (typeof obj.needPlan === 'boolean' || Array.isArray(obj.steps))) return obj;
  return null;
}

/**
 * 从 Planner 输出的文本中提取 plan JSON
 *
 * 支持 ```plan / ```json 代码块包裹，或裸 JSON。
 * 严格解析失败后会做宽松重试（去尾逗号、修中文标点）。
 */
export function parsePlan(text) {
  if (!text) return null;
  const block = text.match(/```(?:plan|json)?\s*(\{[\s\S]*?\})\s*```/);
  const raw = block ? block[1] : text;
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let json = m[0];
  // 先严格解析
  try { return validatePlan(JSON.parse(json)); } catch { /* strict failed */ }
  // 宽松重试：去尾逗号、修中文标点
  json = json
    .replace(/,\s*([}\]])/g, '$1')
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\uFF1A/g, ':');
  try { return validatePlan(JSON.parse(json)); } catch { /* lenient failed */ }
  return null;
}
