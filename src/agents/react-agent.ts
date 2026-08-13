/**
 * ReAct Agent：推理（Reasoning）与行动（Acting）交替进行。
 *
 * 核心循环：
 *   1. 把当前对话发给 LLM，允许其发起工具调用
 *   2. 若模型发起工具调用 → 执行工具 → 把结果作为 tool 消息追加 → 回到 1
 *   3. 若模型直接作答 → 结束，返回最终答案
 *
 * 这是现代 Agent 最经典的范式，LangChain / LlamaIndex 等框架的核心循环都基于此。
 */
import { LlmClient } from "../llm/index.js";
import type { ChatMessage, ToolCall } from "../llm/index.js";
import { ToolRegistry } from "../tools/tool.js";

export interface ReActAgentOptions {
  /** 系统提示词：定义 Agent 角色与行为规则 */
  systemPrompt: string;
  /** 工具注册表 */
  tools?: ToolRegistry;
  /** 最大迭代轮数（一次"模型调用+工具执行"为一轮），防止死循环 */
  maxSteps?: number;
  /** 温度，默认 0（工具调用场景建议低温，保证格式稳定） */
  temperature?: number;
}

export interface AgentStep {
  /** 本轮模型思考/回复文本 */
  thought: string;
  /** 本轮发起的工具调用（可能为空） */
  toolCalls: ToolCall[];
}

export interface AgentResult {
  /** 最终答案 */
  answer: string;
  /** 执行轨迹（每轮一条），便于调试与教学观察 */
  steps: AgentStep[];
  /** 总消耗 token */
  totalTokens: number;
}

const DEFAULT_MAX_STEPS = 10;

export class ReActAgent {
  private readonly llm: LlmClient;
  private readonly options: Required<Pick<ReActAgentOptions, "systemPrompt" | "maxSteps" | "temperature">> & {
    tools: ToolRegistry | undefined;
  };

  constructor(llm: LlmClient, options: ReActAgentOptions) {
    this.llm = llm;
    this.options = {
      systemPrompt: options.systemPrompt,
      tools: options.tools,
      maxSteps: options.maxSteps ?? DEFAULT_MAX_STEPS,
      temperature: options.temperature ?? 0,
    };
  }

  /** 运行 Agent，返回最终答案与执行轨迹 */
  async run(userInput: string): Promise<AgentResult> {
    const messages: ChatMessage[] = [{ role: "system", content: this.options.systemPrompt }];
    const steps: AgentStep[] = [];
    let totalTokens = 0;

    for (let step = 0; step < this.options.maxSteps; step++) {
      messages.push({ role: "user", content: userInput });

      const res = await this.llm.chat({
        messages,
        tools: this.options.tools?.definitions(),
        toolChoice: this.options.tools ? "auto" : undefined,
        temperature: this.options.temperature,
      });
      totalTokens += res.usage?.total_tokens ?? 0;

      const choice = res.choices[0];
      if (!choice) {
        throw new Error("LLM 未返回任何选择");
      }
      const toolCalls = choice.message.tool_calls ?? [];
      const thought = choice.message.content ?? "";
      steps.push({ thought, toolCalls });

      if (toolCalls.length === 0) {
        if (!thought) {
          throw new Error("LLM 返回了空回复");
        }
        return { answer: thought, steps, totalTokens };
      }

      // 有工具调用：执行并追加结果
      const assistantMessage: ChatMessage = {
        role: "assistant",
        content: thought,
        tool_calls: toolCalls,
      };
      // 上一条消息是 user 消息，替换为 assistant 消息（本轮 LLM 的输出）
      messages[messages.length - 1] = assistantMessage;

      for (const call of toolCalls) {
        const toolName = call.function.name;
        const result = this.options.tools
          ? await this.options.tools.call(toolName, call.function.arguments)
          : `Error: 未注册任何工具，无法执行 ${toolName}`;
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: result,
        });
      }
    }

    throw new Error(`Agent 超过最大迭代轮数（${this.options.maxSteps}），仍未给出最终答案`);
  }
}
