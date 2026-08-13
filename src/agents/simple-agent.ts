/**
 * 简单 Agent：一轮对话，无工具。
 *
 * 这是最朴素的 Agent 形态——把用户输入包上系统提示词发给 LLM，
 * 直接返回回复。适合问答、总结、翻译等无需外部能力的任务。
 */
import { LlmClient } from "../llm/index.js";
import type { ChatMessage } from "../llm/index.js";

export interface SimpleAgentOptions {
  /** 系统提示词：定义角色、语气、输出格式 */
  systemPrompt: string;
  temperature?: number;
  maxTokens?: number;
}

export interface SimpleAgentResult {
  answer: string;
  totalTokens: number;
}

export class SimpleAgent {
  private readonly llm: LlmClient;
  private readonly options: SimpleAgentOptions;

  constructor(llm: LlmClient, options: SimpleAgentOptions) {
    this.llm = llm;
    this.options = options;
  }

  async run(userInput: string): Promise<SimpleAgentResult> {
    const messages: ChatMessage[] = [
      { role: "system", content: this.options.systemPrompt },
      { role: "user", content: userInput },
    ];
    const res = await this.llm.chat({
      messages,
      temperature: this.options.temperature,
      maxTokens: this.options.maxTokens,
    });
    const answer = res.choices[0]?.message.content;
    if (!answer) {
      throw new Error("LLM 返回了空回复");
    }
    return { answer, totalTokens: res.usage?.total_tokens ?? 0 };
  }
}
