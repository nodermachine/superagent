/**
 * src/config.js — SuperAgent 配置中心
 *
 * 所有可调参数、工具列表、角色提示词模板集中在这里。
 * 修改模型名称、增减工具、调整 prompt 只需改这一个文件。
 */

import path from 'node:path';

// ═══════════════════════════════════════════════
// 模型配置
// ═══════════════════════════════════════════════

/** 纯文本对话使用的主模型 */
export const MODEL_TEXT = process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-20250514';

/** 多模态（带图片）请求使用的模型 */
export const MODEL_VISION = process.env.ANTHROPIC_MODEL_VISION ?? MODEL_TEXT;

/** 主模型命中内容审查时自动切换的兆底模型 */
export const MODEL_FALLBACK = process.env.ANTHROPIC_MODEL_FALLBACK ?? 'claude-sonnet-4-20250514';

// ═══════════════════════════════════════════════
// 工具列表
// ═══════════════════════════════════════════════

/** Executor 拥有的全量工具（读写 + shell + web） */
export const EXECUTOR_TOOLS = [
  'Read', 'Write', 'Edit', 'Bash', 'Glob', 'Grep',
  'mcp__web__WebSearch', 'mcp__web__WebFetch',
];

/** Planner 拥有的工具（与 Executor 相同，但通过 prompt 约束其只做规划） */
export const PLANNER_TOOLS = [
  'Read', 'Write', 'Edit', 'Bash', 'Glob', 'Grep',
  'mcp__web__WebSearch', 'mcp__web__WebFetch',
];

// ═══════════════════════════════════════════════
// 开关 & 正则
// ═══════════════════════════════════════════════

/** Plan-Execute 总开关：SUPERAGENT_PLAN=0 退化为原单次 query 行为（应急逃生口） */
export const PLAN_ENABLED = process.env.SUPERAGENT_PLAN !== '0' && process.env.LUNA_PLAN !== '0';

/** 命中内容安全审查的特征正则 */
export const INSPECTION_RE = /data_inspection_failed|Input text data may contain inappropriate content/i;

/** 简单请求判定：命中则跳过 Planner 直接执行，减少延迟 */
export const SIMPLE_RE = /^(你好|hi|hello|hey|谢谢|thanks|帮我|能不能|什么|是什么|怎么).{0,30}$/i;

// ═══════════════════════════════════════════════
// 路径
// ═══════════════════════════════════════════════

/** 人设文件路径（每次 query 重新读取，改完即生效） */
export const PERSONA_PATH = path.resolve(process.cwd(), 'agent-persona.md');

/** 项目级 skills 目录 */
export const PROJECT_SKILLS_DIR = path.resolve(process.cwd(), 'skills');

// ═══════════════════════════════════════════════
// 角色提示词模板（append 到主 persona 之后）
// ═══════════════════════════════════════════════

/** Planner 角色约束 — 让模型只输出结构化计划，不执行 */
export const PLANNER_ROLE = `

---
## 当前阶段:Planner(规划者)

你现在是 **Planner**,负责把主人的请求拆成可执行计划。**你没有写文件 / 跑命令的权限**,严禁执行任何修改性操作,只能用只读工具探查现状。

先按需 Read/Grep/Glob 了解现状,然后输出**唯一一个**计划块,格式严格如下(\`\`\`plan 包裹):

\`\`\`plan
{
  "needPlan": <true|false>,
  "reason": "<一句话:为什么需要/不需要拆步>",
  "steps": [
    {"id": 1, "goal": "<这步达成什么>", "verifyHint": "<如何验证成功,如:跑 xxx 测试 / 检查文件存在 / 编译通过>"}
  ]
}
\`\`\`

判定:
- 简单问答、纯解释、单步即可完成 → \`needPlan: false\`,steps 留空
- 多步、有依赖、涉及多文件 / 多次工具调用 → \`needPlan: true\`,steps 写清每步目标和验证方式

输出计划后**立即停止**,不执行步骤,不额外寒暄。`;

/** Reflector 角色约束 — 诊断失败并修复，只有一次机会 */
export const REFLECTOR_ROLE = `

---
## 当前阶段:Reflector(反思者)

你现在是 **Reflector**。执行器在某个子任务上失败了,你的职责:
1. 诊断根因(看 tool_result 的错误)
2. **优先用客观验证**(跑测试 / 编译 / lint)判断,别凭主观
3. 给出具体修复并执行

这是**唯一一次**反思机会,修完说明修了什么,不要无限重试。`;
