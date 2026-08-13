/**
 * Plan-and-Solve Agent：先规划，再逐步求解。
 *
 * 两步结构：
 *   1. Planner：把任务分解为编号子步骤
 *   2. Solver：逐个执行子步骤（可带工具），最终汇总答案
 *
 * 相比 ReAct 的"走一步看一步"，P&S 更适合步骤明确的长任务。
 */
import { LlmClient } from "../llm/index.js";
import type { ChatMessage } from "../llm/index.js";
import { ToolRegistry } from "../tools/tool.js";

export interface PlanSolveOptions {
  /** 系统提示词：描述 Agent 职责 */
  systemPrompt: string;
  /** 工具注册表（可选，solver 使用） */
  tools?: ToolRegistry;
  temperature?: number;
  /** 单步最大迭代轮数 */
  maxStepsPerTask?: number;
}

export interface PlanStep {
  /** 步骤编号（1 起） */
  index: number;
  /** 步骤内容 */
  description: string;
  /** 该步骤执行过程（含工具调用轨迹摘要） */
  result: string;
}

export interface PlanSolveResult {
  /** 计划 */
  plan: string[];
  /** 每一步的结果 */
  steps: PlanStep[];
  /** 最终答案 */
  answer: string;
  totalTokens: number;
}

const DEFAULT_MAX_STEPS = 6;

export class PlanSolveAgent {
  private readonly llm: LlmClient;
  private readonly options: Required<Pick<PlanSolveOptions, "systemPrompt" | "maxStepsPerTask" | "temperature">> & {
    tools: ToolRegistry | undefined;
  };

  constructor(llm: LlmClient, options: PlanSolveOptions) {
    this.llm = llm;
    this.options = {
      systemPrompt: options.systemPrompt,
      tools: options.tools,
      temperature: options.temperature ?? 0,
      maxStepsPerTask: options.maxStepsPerTask ?? DEFAULT_MAX_STEPS,
    };
  }

  async run(userInput: string): Promise<PlanSolveResult> {
    const plan = await this.makePlan(userInput);
    const steps: PlanStep[] = [];
    let totalTokens = 0;

    const messages: ChatMessage[] = [
      { role: "system", content: this.options.systemPrompt },
      { role: "user", content: userInput },
      {
        role: "assistant",
        content: `计划如下：\n${plan.map((p, i) => `${i + 1}. ${p}`).join("\n")}`,
      },
    ];

    for (const [i, task] of plan.entries()) {
      const stepResult = await this.solveStep(messages, i + 1, task);
      totalTokens += stepResult.tokens;
      steps.push({ index: i + 1, description: task, result: stepResult.answer });
      messages.push({
        role: "assistant",
        content: `第 ${i + 1} 步完成：${stepResult.answer}`,
      });
    }

    const finalRes = await this.llm.chat({
      messages: [
        ...messages,
        {
          role: "user",
          content: "请基于以上各步骤的结果，给出最终完整答案。",
        },
      ],
      temperature: this.options.temperature,
    });
    totalTokens += finalRes.usage?.total_tokens ?? 0;
    const answer = finalRes.choices[0]?.message.content;
    if (!answer) {
      throw new Error("LLM 未返回最终答案");
    }
    return { plan, steps, answer, totalTokens };
  }

  /** Planner：生成编号计划 */
  private async makePlan(userInput: string): Promise<string[]> {
    const res = await this.llm.chatJSON<{ steps: string[] }>({
      messages: [
        {
          role: "system",
          content:
            "你是一个任务规划器。把用户任务分解为 2-6 个可顺序执行的子步骤。" +
            "只输出 JSON：{\"steps\": [\"步骤1\", \"步骤2\", ...]}，步骤描述要具体、可独立执行。",
        },
        { role: "user", content: userInput },
      ],
      temperature: this.options.temperature,
    });
    if (!Array.isArray(res.steps) || res.steps.length === 0) {
      throw new Error("规划器返回了无效计划");
    }
    return res.steps;
  }

  /** Solver：执行单个子步骤（允许工具调用） */
  private async solveStep(
    messages: ChatMessage[],
    stepIndex: number,
    task: string,
  ): Promise<{ answer: string; tokens: number }> {
    const stepMessages: ChatMessage[] = [
      ...messages,
      { role: "user", content: `请执行第 ${stepIndex} 步：${task}` },
    ];
    let tokens = 0;

    for (let round = 0; round < this.options.maxStepsPerTask; round++) {
      const res = await this.llm.chat({
        messages: stepMessages,
        tools: this.options.tools?.definitions(),
        toolChoice: this.options.tools ? "auto" : undefined,
        temperature: this.options.temperature,
      });
      tokens += res.usage?.total_tokens ?? 0;
      const choice = res.choices[0];
      if (!choice) {
        throw new Error("LLM 未返回任何选择");
      }
      const toolCalls = choice.message.tool_calls ?? [];
      const content = choice.message.content ?? "";

      if (toolCalls.length === 0) {
        return { answer: content || "（无输出）", tokens };
      }
      stepMessages.push({
        role: "assistant",
        content,
        tool_calls: toolCalls,
      });
      for (const call of toolCalls) {
        const result = this.options.tools
          ? await this.options.tools.call(call.function.name, call.function.arguments)
          : `Error: 未注册任何工具，无法执行 ${call.function.name}`;
        stepMessages.push({ role: "tool", tool_call_id: call.id, content: result });
      }
    }
    throw new Error(`第 ${stepIndex} 步超过最大迭代轮数`);
  }
}
