/**
 * Reflection Agent：先答题，再自我反思，最后修订答案。
 *
 * 结构：
 *   1. Actor：根据任务生成初版答案
 *   2. Reflector：以批评者视角审视初版，指出错误与不足
 *   3. Reviser：结合反思修订答案
 *
 * 适合对质量要求高的任务：写作、代码生成、方案设计。
 * 也可以按需多轮迭代反思（reflectRounds）。
 */
import { LlmClient } from "../llm/index.js";
import type { ChatMessage } from "../llm/index.js";

export interface ReflectionOptions {
  /** 系统提示词：定义任务与输出要求 */
  systemPrompt: string;
  /** 反思轮数，默认 1 */
  reflectRounds?: number;
  temperature?: number;
}

export interface ReflectionRound {
  /** 本轮初版答案 */
  draft: string;
  /** 本轮反思意见 */
  critique: string;
}

export interface ReflectionResult {
  rounds: ReflectionRound[];
  /** 最终答案 */
  answer: string;
  totalTokens: number;
}

const DEFAULT_REFLECT_ROUNDS = 1;
const MAX_REFLECT_ROUNDS = 3;

export class ReflectionAgent {
  private readonly llm: LlmClient;
  private readonly options: Required<Pick<ReflectionOptions, "systemPrompt" | "temperature">> & {
    reflectRounds: number;
  };

  constructor(llm: LlmClient, options: ReflectionOptions) {
    this.llm = llm;
    const rounds = options.reflectRounds ?? DEFAULT_REFLECT_ROUNDS;
    this.options = {
      systemPrompt: options.systemPrompt,
      reflectRounds: Math.min(Math.max(rounds, 1), MAX_REFLECT_ROUNDS),
      temperature: options.temperature ?? 0.3,
    };
  }

  async run(userInput: string): Promise<ReflectionResult> {
    const rounds: ReflectionRound[] = [];
    let totalTokens = 0;
    let draft = await this.act(userInput);
    totalTokens += draft.tokens;

    for (let i = 0; i < this.options.reflectRounds; i++) {
      const critique = await this.reflect(userInput, draft.answer);
      totalTokens += critique.tokens;
      const revised = await this.revise(userInput, draft.answer, critique.answer);
      totalTokens += revised.tokens;
      rounds.push({ draft: draft.answer, critique: critique.answer });
      draft = revised;
    }

    return { rounds, answer: draft.answer, totalTokens };
  }

  /** Actor：生成答案 */
  private async act(userInput: string): Promise<{ answer: string; tokens: number }> {
    return this.singleTurn(
      [
        { role: "system", content: this.options.systemPrompt },
        { role: "user", content: userInput },
      ],
      this.options.temperature,
    );
  }

  /** Reflector：批评审视 */
  private async reflect(
    userInput: string,
    draft: string,
  ): Promise<{ answer: string; tokens: number }> {
    return this.singleTurn(
      [
        {
          role: "system",
          content:
            "你是一位严格的评审专家。请审视下面这份答案，指出其中的错误、遗漏和可改进之处。" +
            "只输出评审意见，不要重写答案。",
        },
        { role: "user", content: `任务：${userInput}\n\n待评审答案：\n${draft}` },
      ],
      0.2,
    );
  }

  /** Reviser：结合反思修订 */
  private async revise(
    userInput: string,
    draft: string,
    critique: string,
  ): Promise<{ answer: string; tokens: number }> {
    return this.singleTurn(
      [
        { role: "system", content: this.options.systemPrompt },
        {
          role: "user",
          content: `任务：${userInput}\n\n你的初版答案：\n${draft}\n\n评审意见：\n${critique}\n\n请根据评审意见给出修订后的最终答案。`,
        },
      ],
      this.options.temperature,
    );
  }

  private async singleTurn(
    messages: ChatMessage[],
    temperature: number,
  ): Promise<{ answer: string; tokens: number }> {
    const res = await this.llm.chat({ messages, temperature });
    const answer = res.choices[0]?.message.content;
    if (!answer) {
      throw new Error("LLM 返回了空回复");
    }
    return { answer, tokens: res.usage?.total_tokens ?? 0 };
  }
}
