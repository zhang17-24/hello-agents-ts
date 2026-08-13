/**
 * 第 7 章：带记忆与工具调用的自定义 Agent（对应原书 my_simple_agent.py）
 *
 * 展示如何基于核心库的积木（LlmClient + ToolRegistry）组装自己的 Agent：
 *   1. 多轮对话历史（记忆）
 *   2. [TOOL_CALL:工具名:参数] 提示词语法——不依赖 function calling，
 *      演示「协议可以由你自己设计」这一框架构建的核心思想
 *   3. 工具调用结果自动注入对话，模型基于结果继续回答
 *
 * 运行：npx tsx chapters/chapter07-your-own-framework/code/my-main.ts
 */
import { LlmClient, ToolRegistry } from "../../../src/index.js";
import type { ChatMessage } from "../../../src/index.js";

export interface MyAgentOptions {
  name: string;
  systemPrompt?: string;
  tools?: ToolRegistry;
  enableToolCalling?: boolean;
  temperature?: number;
}

interface ParsedToolCall {
  toolName: string;
  parameters: string;
}

export class MySimpleAgent {
  readonly name: string;
  private readonly llm: LlmClient;
  private readonly systemPrompt: string;
  private readonly tools?: ToolRegistry;
  private readonly enableToolCalling: boolean;
  private readonly temperature: number;
  /** 多轮对话历史（记忆） */
  private readonly history: ChatMessage[] = [];

  constructor(llm: LlmClient, options: MyAgentOptions) {
    this.llm = llm;
    this.name = options.name;
    this.systemPrompt = options.systemPrompt ?? "你是一个有用的 AI 助手。";
    this.tools = options.tools;
    this.enableToolCalling = (options.enableToolCalling ?? true) && options.tools !== undefined;
    this.temperature = options.temperature ?? 0;
  }

  /** 运行一轮对话，返回模型回复 */
  async run(inputText: string, maxToolIterations = 3): Promise<string> {
    console.log(`🤖 ${this.name} 正在处理: ${inputText}`);

    const messages: ChatMessage[] = [
      { role: "system", content: this.buildSystemPrompt() },
      ...this.history,
      { role: "user", content: inputText },
    ];

    let response: string;
    if (!this.enableToolCalling) {
      response = await this.llmOnly(messages);
    } else {
      response = await this.runWithTools(messages, maxToolIterations);
    }

    this.history.push({ role: "user", content: inputText });
    this.history.push({ role: "assistant", content: response });
    console.log(`✅ ${this.name} 响应完成`);
    return response;
  }

  /** 纯对话（无工具） */
  private async llmOnly(messages: ChatMessage[]): Promise<string> {
    const res = await this.llm.chat({ messages, temperature: this.temperature });
    return res.choices[0]?.message.content ?? "";
  }

  /** 带工具调用的循环 */
  private async runWithTools(messages: ChatMessage[], maxToolIterations: number): Promise<string> {
    for (let iteration = 0; iteration < maxToolIterations; iteration++) {
      const res = await this.llm.chat({ messages, temperature: this.temperature });
      const response = res.choices[0]?.message.content ?? "";
      if (!response) {
        return "抱歉，我没有生成有效的回复。";
      }

      const toolCalls = this.parseToolCalls(response);
      if (toolCalls.length === 0) {
        return response;
      }

      console.log(`🔧 检测到 ${toolCalls.length} 个工具调用`);
      const results: string[] = [];
      for (const call of toolCalls) {
        const result = await this.executeToolCall(call.toolName, call.parameters);
        console.log(`  → ${call.toolName}: ${result.slice(0, 100)}${result.length > 100 ? "..." : ""}`);
        results.push(result);
      }

      // 把工具结果注入对话，让模型基于结果继续回答
      messages.push({ role: "assistant", content: response });
      messages.push({
        role: "user",
        content: `工具调用结果如下：\n${results.map((r, i) => `[结果${i + 1}] ${r}`).join("\n")}\n\n请基于以上结果继续回答用户的问题。`,
      });
    }
    return "抱歉，工具调用次数过多，未能完成任务。";
  }

  /** 系统提示词：注入工具描述与调用语法 */
  private buildSystemPrompt(): string {
    if (!this.enableToolCalling || !this.tools || this.tools.list().length === 0) {
      return this.systemPrompt;
    }
    const toolsDesc = this.tools
      .list()
      .map((t) => `- ${t.name}: ${t.description}`)
      .join("\n");
    return (
      `${this.systemPrompt}\n\n## 可用工具\n${toolsDesc}\n\n` +
      "## 工具调用格式\n" +
      "当需要使用工具时，请使用以下格式（可在一段话中嵌入多个）：\n" +
      "`[TOOL_CALL:工具名:参数]`\n" +
      "例如：`[TOOL_CALL:my_calculator:2+3]`\n\n" +
      "工具调用结果会自动插入到对话中，然后你可以基于结果继续回答。"
    );
  }

  /**
   * 执行一次工具调用（协议适配）。
   * [TOOL_CALL:...] 语法允许两种参数形式：
   *   1. JSON 字符串（如 {"expression":"2+3"}）——直接按 JSON 解析执行；
   *   2. 裸文本（如 2+3）——按惯例绑定到工具 schema 中唯一的参数。
   */
  private async executeToolCall(toolName: string, parameters: string): Promise<string> {
    try {
      JSON.parse(parameters);
      return await this.tools!.call(toolName, parameters);
    } catch {
      const tool = this.tools!.get(toolName);
      const properties = (tool?.parameters as { properties?: Record<string, unknown> } | undefined)
        ?.properties;
      const propNames = properties ? Object.keys(properties) : [];
      if (propNames.length === 1) {
        return await this.tools!.call(
          toolName,
          JSON.stringify({ [propNames[0]!]: parameters }),
        );
      }
      return `Error: 工具 ${toolName} 需要 JSON 参数，收到：${parameters.slice(0, 100)}`;
    }
  }

  /** 解析响应中的 [TOOL_CALL:名称:参数] 语法 */
  private parseToolCalls(response: string): ParsedToolCall[] {
    const calls: ParsedToolCall[] = [];
    const pattern = /\[TOOL_CALL:([^:\]]+):([^\]]*)\]/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(response)) !== null) {
      calls.push({ toolName: match[1]!.trim(), parameters: match[2]!.trim() });
    }
    return calls;
  }

  /** 清空对话历史 */
  reset(): void {
    this.history.length = 0;
  }

  getHistory(): readonly ChatMessage[] {
    return this.history;
  }
}
