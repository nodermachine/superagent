/**
 * src/agent.js — Plan-Execute-Reflect 编排器
 *
 * 对外唯一接口：runAgent({ prompt, sessionId, images, abortController })
 *
 * 三段式管线：
 *   1. Planner — 规划（只读探查 + 输出结构化 plan）
 *   2. Executor — 逐步执行（每步独立 session，防上下文雪崩）
 *   3. Reflector — 失败反思（诊断 + 修复 + 验证，仅一次机会）
 *
 * 快捷路径：
 *   - SUPERAGENT_PLAN=0 → 关闭 plan，退化为单次 query
 *   - 简单请求（短 prompt + 匹配 SIMPLE_RE）→ 跳过 Planner 直接执行
 */

import {
  MODEL_TEXT, EXECUTOR_TOOLS, PLANNER_TOOLS,
  PLANNER_ROLE, REFLECTOR_ROLE,
  PLAN_ENABLED, SIMPLE_RE,
} from './config.js';
import { withFallback, phaseModel, parsePlan } from './query.js';

export function runAgent({ prompt, sessionId, images = [], abortController }) {
  // ─── 退化路径：关闭 plan，走原单次行为 ───
  if (!PLAN_ENABLED) {
    return (async function* () {
      yield* withFallback({
        prompt, images, model: phaseModel(images),
        sessionId, abortController, tools: EXECUTOR_TOOLS, roleAppend: '',
      });
    })();
  }

  // ─── 主管线 ───
  return (async function* () {
    let currentSessionId = sessionId ?? null;

    // ─── 快捷路径：简单请求跳过 Planner ───
    const isSimple = !images.length && prompt.length < 60 && SIMPLE_RE.test(prompt.trim());
    if (isSimple) {
      yield* withFallback({
        prompt, images, model: MODEL_TEXT,
        sessionId: currentSessionId, abortController, tools: EXECUTOR_TOOLS, roleAppend: '',
      });
      return;
    }

    // ─── Phase 1: Planner ───
    const plannerState = yield* withFallback({
      prompt, images, model: phaseModel(images),
      sessionId: currentSessionId, abortController,
      tools: PLANNER_TOOLS, roleAppend: PLANNER_ROLE,
    });
    const planText = plannerState.text;
    currentSessionId = plannerState.sessionId ?? currentSessionId;

    // 解析 plan JSON
    const plan = parsePlan(planText);
    const steps = Array.isArray(plan?.steps)
      ? plan.steps
          .filter((s) => s && s.goal)
          .map((s, i) => ({ id: s.id ?? i + 1, goal: String(s.goal), verifyHint: s.verifyHint ? String(s.verifyHint) : '' }))
      : [];
    const effectivePlan = plan?.needPlan === true && steps.length > 0;

    // 通知前端 plan 结果
    yield { type: 'plan', needPlan: effectivePlan, steps, reason: plan?.reason ?? '' };

    // ─── Phase 2a: 无需 plan，单次直接回答 ───
    if (!effectivePlan) {
      yield* withFallback({
        prompt, images, model: phaseModel(images),
        sessionId: currentSessionId, abortController, tools: EXECUTOR_TOOLS, roleAppend: '',
      });
      return;
    }

    // ─── Phase 2b: 逐步执行（独立 session 防上下文雪崩） ───
    const total = steps.length;
    const planSummary = steps.map((s) => `${s.id}. ${s.goal}`).join('\n');

    for (let i = 0; i < total; i++) {
      const step = steps[i];
      const stepPrompt = `【执行计划】(${i + 1}/${total})\n${planSummary}\n\n` +
        `当前执行第 ${step.id} 步:\n目标: ${step.goal}\n` +
        (step.verifyHint ? `验证: ${step.verifyHint}\n` : '') +
        `\n只执行这一步。若已在前面顺带完成,直接说明已完成即可。完成后用一句话总结结果。`;

      // 每步独立 session + 固定 TEXT 模型
      const exState = yield* withFallback({
        prompt: stepPrompt, images: [], model: MODEL_TEXT,
        sessionId: null, abortController, tools: EXECUTOR_TOOLS, roleAppend: '',
      });

      // ─── Phase 3: Reflector（该步失败时触发，最多 1 次） ───
      if (exState.failures.length > 0) {
        const failureText = exState.failures.join('\n---\n').slice(0, 4000);
        yield { type: 'reflection', phase: 'start', step: step.id, goal: step.goal, failure: failureText };

        const refPrompt = `执行计划第 ${step.id} 步「${step.goal}」时出现失败:\n\n${failureText}\n\n` +
          `诊断根因并修复。` +
          (step.verifyHint ? `修完后必须执行验证: ${step.verifyHint}，确认通过再结束。` : '') +
          `这是唯一一次反思机会,修完说明修了什么。`;

        // Reflector 使用 executor 的 sessionId（看到失败的工具调用上下文）
        yield* withFallback({
          prompt: refPrompt, images: [], model: MODEL_TEXT,
          sessionId: exState.sessionId, abortController, tools: EXECUTOR_TOOLS, roleAppend: REFLECTOR_ROLE,
        });
        yield { type: 'reflection', phase: 'end', step: step.id };
      }
    }
  })();
}
